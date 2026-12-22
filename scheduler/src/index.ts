// The Worker: routes, and the Durable Object that hosts the scheduler (src/core.ts).
import { DurableObject } from "cloudflare:workers";
import { Hono } from "hono";
import buildList from "../build-list.json";
import { Refused, REPO, SchedulerCore, WORKFLOW } from "./core.ts";
import { isPackageName } from "./sources.ts";
import { validBearer, validSignature } from "./webhook.ts";

interface Env {
  SCHEDULER: DurableObjectNamespace<Scheduler>;
  GITHUB_DISPATCH_TOKEN?: string;
  GITHUB_WEBHOOK_SECRET?: string;
  ADMIN_KEY?: string;
}

type Reply = { status: 200 | 400 | 403 | 404 | 409 | 502; body: unknown };

const MAX_SOCKETS = 500;
const MAX_WEBHOOK_BYTES = 5_000_000;

export class Scheduler extends DurableObject<Env> {
  private core: SchedulerCore;
  /** The sections last sent, to send only what changed. Lost on hibernation: then all are sent. */
  private sent: Record<string, string> = {};

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.core = new SchedulerCore({
      sql: (query, ...args) => ctx.storage.sql.exec(query, ...args).toArray(),
      fetch: (url, init) => fetch(url, init),
      now: () => Date.now(),
      buildList,
      githubToken: env.GITHUB_DISPATCH_TOKEN,
      changed: () => this.broadcast(),
    });
    // Answered without waking the object; the dashboard uses it to notice a dead connection.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
    ctx.blockConcurrencyWhile(async () => {
      if ((await ctx.storage.getAlarm()) === null) await this.schedule();
    });
  }

  private schedule() {
    // At least a second apart, so that no mistake can turn the alarm into a busy loop.
    return this.ctx.storage.setAlarm(Math.max(Date.now() + 1000, this.core.nextDue()));
  }

  override async alarm() {
    try {
      await this.core.tick();
    } finally {
      await this.schedule();
    }
  }

  /** For the cron: constructing the object has already made sure that there is an alarm. */
  wake() {}

  // JSON text rather than objects: every caller serializes it anyway.
  state() {
    return JSON.stringify({ now: Date.now(), ...this.core.snapshot() });
  }
  decisions(before: number | null, limit: number, pkg: string | null) {
    return JSON.stringify(this.core.decisions(before, limit, pkg));
  }
  report() {
    return JSON.stringify(this.core.dryRunReport());
  }

  async github(event: "workflow_run" | "workflow_job", payload: any) {
    if (event === "workflow_run") this.core.onRun(payload);
    else this.core.onJob(payload);
    await this.schedule();
  }

  async admin(action: string, body: any): Promise<Reply> {
    try {
      const result =
        action === "settings" ? this.core.setSettings(body)
        : action === "versions" ? await this.core.setVersions(body)
        : action === "epoch" ? await this.core.bumpEpoch(body.stream)
        : action === "build" ? await this.core.buildNow(body.package, body.stream)
        : null;
      await this.schedule();
      return result ? { status: 200, body: result } : { status: 404, body: { error: "no such action" } };
    } catch (e) {
      if (e instanceof Refused) return { status: e.status, body: { error: e.message } };
      throw e;
    }
  }

  // ---- Live updates ----

  override async fetch(): Promise<Response> {
    if (this.ctx.getWebSockets().length >= MAX_SOCKETS) return new Response("Too many viewers; use /api/state", { status: 503 });
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server);
    server.send(JSON.stringify({ type: "snapshot", now: Date.now(), sections: this.core.snapshot() }));
    return new Response(null, { status: 101, webSocket: client });
  }

  private broadcast() {
    const sockets = this.ctx.getWebSockets();
    if (!sockets.length) {
      this.sent = {}; // the next viewer starts from a snapshot, which `sent` would not describe
      return;
    }
    const sections: Record<string, unknown> = {};
    for (const [name, value] of Object.entries(this.core.snapshot())) {
      const text = JSON.stringify(value);
      if (this.sent[name] === text) continue;
      this.sent[name] = text;
      sections[name] = value;
    }
    if (!Object.keys(sections).length) return;
    const message = JSON.stringify({ type: "delta", now: Date.now(), sections });
    for (const socket of sockets) {
      try {
        socket.send(message);
      } catch {
        // Already closing.
      }
    }
  }

  override webSocketMessage() {} // Viewers have nothing to say.
  override webSocketClose(socket: WebSocket, code: number) {
    try {
      socket.close(code === 1005 || code === 1006 ? 1000 : code);
    } catch {
      // Already closed.
    }
  }
}

// Near git.bioconductor.org, which nearly all of its requests go to.
const scheduler = (env: Env) => env.SCHEDULER.get(env.SCHEDULER.idFromName("main"), { locationHint: "enam" });
const json = (text: string, maxAge: number) =>
  new Response(text, { headers: { "content-type": "application/json; charset=utf-8", "cache-control": `public, max-age=${maxAge}`, "access-control-allow-origin": "*" } });

const app = new Hono<{ Bindings: Env }>();

app.get("/api/state", async (c) => json(await scheduler(c.env).state(), 5));
app.get("/api/dry-run-report", async (c) => json(await scheduler(c.env).report(), 60));
app.get("/api/decisions", async (c) => {
  const number = (name: string) => (/^\d{1,15}$/.test(c.req.query(name) ?? "") ? Number(c.req.query(name)) : null);
  const pkg = c.req.query("package") ?? null;
  if (pkg !== null && !isPackageName(pkg)) return c.json({ error: "not a package name" }, 400);
  return json(await scheduler(c.env).decisions(number("before"), Math.min(Math.max(number("limit") ?? 50, 1), 200), pkg), 5);
});
app.get("/live", (c) => {
  if (c.req.header("upgrade")?.toLowerCase() !== "websocket") return c.json({ error: "this is a WebSocket; see /api/state" }, 426);
  return scheduler(c.env).fetch(c.req.raw);
});

app.post("/github/webhook", async (c) => {
  if (!c.env.GITHUB_WEBHOOK_SECRET) return c.json({ error: "no webhook secret is configured" }, 503);
  if (Number(c.req.header("content-length") ?? 0) > MAX_WEBHOOK_BYTES) return c.json({ error: "too large" }, 413);
  const body = await c.req.arrayBuffer();
  if (!(await validSignature(c.env.GITHUB_WEBHOOK_SECRET, body, c.req.header("x-hub-signature-256")))) return c.json({ error: "bad signature" }, 401);
  const event = c.req.header("x-github-event");
  let payload: any;
  try {
    payload = JSON.parse(new TextDecoder().decode(body));
  } catch {
    return c.json({ error: "not JSON; set the webhook's content type to application/json" }, 400);
  }
  if (payload.repository?.full_name !== REPO) return c.json({ ignored: "another repository" });
  if (event === "workflow_run" && String(payload.workflow_run?.path).startsWith(`.github/workflows/${WORKFLOW}`)) {
    const { id, run_attempt, display_title, status, conclusion, created_at, run_started_at, updated_at } = payload.workflow_run;
    await scheduler(c.env).github("workflow_run", { id, run_attempt, display_title, status, conclusion, created_at, run_started_at, updated_at });
  } else if (event === "workflow_job" && payload.workflow_job) {
    const { id, run_id, run_attempt, name, status, conclusion, started_at, completed_at, steps } = payload.workflow_job;
    await scheduler(c.env).github("workflow_job", {
      id, run_id, run_attempt, name, status, conclusion, started_at, completed_at,
      steps: (steps ?? []).map((s: any) => ({ name: s.name, conclusion: s.conclusion })),
    });
  } else return c.json({ ignored: event ?? "no event" });
  return c.json({ ok: true });
});

app.post("/admin/:action", async (c) => {
  if (!c.env.ADMIN_KEY) return c.json({ error: "no admin key is configured" }, 503);
  if (!(await validBearer(c.env.ADMIN_KEY, c.req.header("authorization")))) return c.json({ error: "bad admin key" }, 401);
  const body = await c.req.json().catch(() => null);
  if (!body || typeof body !== "object") return c.json({ error: "send a JSON object" }, 400);
  const reply = (await scheduler(c.env).admin(c.req.param("action"), body)) as Reply;
  return c.json(reply.body as object, reply.status);
});

app.notFound((c) => c.json({ error: "not found" }, 404));

export default {
  fetch: app.fetch,
  scheduled: (_event, env) => scheduler(env).wake() as Promise<void>,
} satisfies ExportedHandler<Env>;
