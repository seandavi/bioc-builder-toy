// The Worker in the real runtime (workerd), with its real configuration: routes, cache, limits,
// sockets and alarm. Its own requests go nowhere (see runtime-worker.ts).
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";
import { createTestHarness, experimental_readRawConfig } from "wrangler";

const root = fileURLToPath(new URL("..", import.meta.url));
const { rawConfig } = experimental_readRawConfig({ config: `${root}wrangler.jsonc` });
const server = createTestHarness({
  root,
  workers: [{ config: { ...rawConfig, main: "test/runtime-worker.ts", vars: { GITHUB_WEBHOOK_SECRET: "s", ADMIN_KEY: "k" } } }],
});
let object: any;
before(async () => {
  await server.listen();
  const { SCHEDULER } = await server.getWorker().getEnv();
  object = SCHEDULER.get(SCHEDULER.idFromName("main"));
});
after(() => server.close());

const cron = () => server.getWorker().scheduled({ cron: "*/15 * * * *" });
const get = (path: string, ip = "192.0.2.1", init: any = {}) => server.fetch(path, { ...init, headers: { "cf-connecting-ip": ip, ...init.headers } });
/** Open /live; resolves to the socket, its messages so far, and how it was closed. */
async function live(ip: string) {
  const { webSocket } = (await get("/live", ip, { headers: { upgrade: "websocket" } })) as any;
  const viewer = { socket: webSocket, messages: [] as string[], closed: null as null | { code: number; reason: string } };
  webSocket.addEventListener("message", ({ data }: any) => viewer.messages.push(data));
  webSocket.addEventListener("close", ({ code, reason }: any) => (viewer.closed = { code, reason }));
  webSocket.accept();
  await until(() => viewer.closed || viewer.messages.length);
  return viewer;
}
async function until(what: () => unknown) {
  for (let i = 0; !what() && i < 200; i++) await new Promise((done) => setTimeout(done, 20));
  assert.ok(what(), `waited for ${what}`);
}

test("the cron restores a lost alarm on an object that is still in memory", async () => {
  await object.loseAlarm();
  assert.equal(await object.alarmAt(), null);
  await cron();
  assert.ok((await object.alarmAt()) > Date.now() - 1000);
});

test("odd query strings get the cached state; the object draws it once", async () => {
  await object.countSnapshots();
  await new Promise((done) => setTimeout(done, 2100)); // past the object's own short memory
  const first = await (await get("/api/state?a=1")).text();
  const drawn = await object.snapshotCount();
  for (let i = 0; i < 100; i++) assert.equal(await (await get(`/api/state?x=${i}&x=${i}`)).text(), first); // more than the limit allows past the cache
  assert.equal(await object.snapshotCount(), drawn);
  const report = await get("/api/dry-run-report?y");
  assert.equal(report.headers.get("cache-control"), "public, max-age=60");
  assert.equal(await (await get("/api/dry-run-report?z")).text(), await report.text());
});

test("what the cache cannot hold is limited per viewer", async () => {
  let taken = 0;
  while (taken < 200 && (await get(`/api/decisions?before=${taken}`, "192.0.2.50")).status === 200) taken++;
  assert.ok(taken >= 60 && taken <= 120, `${taken} requests`); // 60 a minute, and a minute may end meanwhile
  assert.equal((await get("/api/decisions?before=1000", "192.0.2.51")).status, 200);
});

test("/live: a ping is answered, anything else ends the connection", async () => {
  const viewer = await live("192.0.2.60");
  assert.equal(JSON.parse(viewer.messages[0]!).type, "snapshot");
  viewer.socket.send("ping");
  await until(() => viewer.messages.includes("pong"));
  assert.equal(viewer.closed, null);
  viewer.socket.send("hello");
  await until(() => viewer.closed);
  assert.equal(viewer.closed!.code, 1008);
});

test("/live: capped per viewer and in total, and silent pages are dropped", async () => {
  const mine: Awaited<ReturnType<typeof live>>[] = [];
  for (let i = 0; i < 9; i++) mine.push(await live("192.0.2.70"));
  assert.deepEqual(mine.map((v) => v.closed?.code ?? "open"), [...Array(8).fill("open"), 4429]);
  const others = await Promise.all(Array.from({ length: 200 }, (_, i) => live(`203.0.113.${i}`)));
  assert.equal(others.filter((v) => !v.closed).length, 192);
  assert.equal(others.find((v) => v.closed)!.closed!.code, 4429);
  await object.silence(2 * 60_000);
  assert.equal(await object.openSockets(), 200);
  await object.silence(4 * 60_000);
  assert.equal(await object.openSockets(), 0);
  assert.equal((await live("192.0.2.70")).closed, null, "there is room again");
});

test("/live: connecting over and over is refused before it reaches the object", async () => {
  let taken = 0;
  for (; taken < 200; taken++) {
    const viewer = await live("192.0.2.80");
    if (viewer.closed) break;
    viewer.socket.close();
    await until(() => viewer.closed); // so that the cap on open connections is not what refuses
  }
  assert.ok(taken >= 60 && taken <= 120, `${taken} connections`);
});

test("webhook: unsigned and oversized bodies are refused, a signed one is taken", async () => {
  const send = (body: any, headers = {}) => get("/github/webhook", "192.0.2.90", { method: "POST", body, headers, duplex: "half" });
  const signed = (body: string) => ({ "x-hub-signature-256": `sha256=${createHmac("sha256", "s").update(body).digest("hex")}`, "x-github-event": "workflow_job" });
  assert.equal((await send("{}")).status, 401);
  assert.equal((await send("{}", signed("{ }"))).status, 401);
  const large = () => new ReadableStream({ start(c) { for (let i = 0; i < 30; i++) c.enqueue(new Uint8Array(50_000)); c.close(); } }); // no Content-Length
  assert.equal((await send(large(), signed(""))).status, 413);
  assert.equal((await send(large())).status, 401, "not read at all");
  const body = JSON.stringify({ repository: { full_name: "seandavi/bioc-builder-toy" }, workflow_job: { id: 1, run_id: 2, run_attempt: 1, name: "build / source", status: "queued", conclusion: null } });
  assert.deepEqual(await (await send(body, signed(body))).json(), { ok: true });
});

test("a tick that fails still sets the next alarm", async () => {
  await object.failTick();
  assert.ok((await object.alarmAt()) !== null);
});
