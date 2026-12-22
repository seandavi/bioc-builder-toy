// The scheduler on a real SQLite database, with the network and the clock replaced.
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { SchedulerCore, type GithubRun } from "../src/core.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const sha = (c: string) => c.repeat(40);
const pkt = (line: string) => (line.length + 4).toString(16).padStart(4, "0") + line;

/** The outside world: git heads, feeds, GitHub and the registry, and a scheduler looking at it. */
class World {
  now = Date.UTC(2026, 11, 21, 12);
  devel: Record<string, string> = { limma: sha("a"), edgeR: sha("b") };
  release: Record<string, string> = { limma: sha("c") };
  feed: { package: string; sha: string; at?: string }[] = [{ package: "limma", sha: sha("a") }];
  runs: GithubRun[] = [];
  jobs: any[] = [];
  dispatches: any[] = [];
  /** What GitHub does with a dispatch: start a run and say so, or something worse. */
  onDispatch: (inputs: any) => Response = (inputs) => Response.json({ workflow_run_id: this.start(inputs.run_id).id });
  receipts: Record<string, string> = {};
  gitRequests = 0;
  githubDown = false;
  db = new DatabaseSync(":memory:");
  core: SchedulerCore;

  constructor(options: { token?: string; buildList?: string[] } = {}) {
    this.core = new SchedulerCore({
      sql: (query, ...args) => this.db.prepare(query).all(...args) as Record<string, any>[],
      fetch: async (url, init) => this.answer(url, init),
      now: () => this.now,
      buildList: options.buildList ?? ["limma", "edgeR"],
      githubToken: "token" in options ? options.token : "t",
    });
  }

  start(id: string): GithubRun {
    const iso = new Date(this.now).toISOString();
    const run = { id: 1000 + this.runs.length, run_attempt: 1, display_title: `https://git.example/x@y [${id}]`, status: "queued", conclusion: null, created_at: iso, updated_at: iso };
    this.runs.push(run);
    return run;
  }

  answer(url: string, init?: RequestInit): Response {
    if (url.endsWith("config.yaml")) return new Response('release_version: "3.24"\ndevel_version: "3.25"\n');
    if (url.endsWith("software.txt")) {
      const own = Object.keys(url.includes("/devel/") ? this.devel : this.release);
      // Enough names to be believed; they have no repository.
      return new Response([...own, ...Array.from({ length: 1000 }, (_, i) => `zz${i}`)].map((p) => `Package: ${p}\n`).join("\n"));
    }
    if (url.includes("gitlog")) {
      const items = url.includes("release") ? [{ package: "limma", sha: sha("c") }] : this.feed;
      return new Response(`<rss>${items.map((i) => `<item><title>${i.package}</title><description> msg </description><pubDate>2026-12-21 06:59:00 -0500</pubDate><guid>${i.sha}</guid></item>`).join("")}</rss>`);
    }
    if (url.startsWith("https://git.bioconductor.org/")) {
      this.gitRequests++;
      const pkg = url.split("/")[4]!;
      const refs = [["devel", this.devel[pkg]], ["RELEASE_3_24", this.release[pkg]]].filter(([, s]) => s);
      if (!refs.length) return new Response(`${pkt("# service=git-upload-pack\n")}0000${pkt("ERR FATAL: no such repo")}`);
      return new Response(`${pkt("# service=git-upload-pack\n")}0000${refs.map(([b, s]) => pkt(`${s} refs/heads/${b}\n`)).join("")}0000`);
    }
    if (url.startsWith("https://registry.")) {
      const status = this.receipts[url.split("/").pop()!];
      return status ? Response.json({ status }) : new Response("no", { status: 404 });
    }
    if (url.endsWith("/dispatches")) {
      const body = JSON.parse(String(init!.body));
      this.dispatches.push(body);
      return this.onDispatch(body.inputs);
    }
    if (this.githubDown) throw new Error("connection lost");
    if (url.includes("/jobs")) return Response.json({ jobs: this.jobs.filter((j) => url.includes(`/runs/${j.run_id}/`)) });
    if (url.includes("/workflows/")) return Response.json({ workflow_runs: this.runs });
    const run = this.runs.find((r) => url.endsWith(`/runs/${r.id}`));
    return run ? Response.json(run) : new Response("{}", { status: 404 });
  }

  /** Run every tick that comes due in this stretch of time. */
  async pass(time: number) {
    const end = this.now + time;
    for (let due = this.core.nextDue(); due <= end; due = this.core.nextDue()) {
      this.now = Math.max(due, this.now + 1000);
      await this.core.tick();
    }
    this.now = end;
  }
  /** GitHub reports the end of a run. */
  finish(run: GithubRun, conclusion: string, jobs: { name: string; conclusion: string; steps?: any[] }[] = []) {
    const iso = new Date(this.now).toISOString();
    Object.assign(run, { status: "completed", conclusion, updated_at: iso });
    jobs.forEach((j, i) => this.core.onJob({ id: run.id * 100 + i, run_id: run.id, run_attempt: run.run_attempt, status: "completed", started_at: iso, completed_at: iso, ...j }));
    this.core.onRun(run);
  }
  decisions(kind: string) {
    return this.core.decisions(null, 200, null).decisions.filter((d) => d.kind === kind);
  }
  attempts() {
    return this.db.prepare("SELECT * FROM attempts ORDER BY rowid").all() as any[];
  }
}

/** A world whose first sweep is over, in live mode. */
async function live(options?: { buildList?: string[] }) {
  const w = new World(options);
  await w.pass(HOUR);
  w.core.setSettings({ mode: "live" });
  return w;
}
const ownError = [{ name: "build / Source pkg and vignettes", conclusion: "failure", steps: [{ name: "Build", conclusion: "failure" }] }];
const lostRunner = [{ name: "build / Source pkg and vignettes", conclusion: "failure", steps: [{ name: "Build", conclusion: null }] }];

test("first sight is a baseline; a new commit would build once, whoever finds it", async () => {
  const w = new World();
  await w.pass(HOUR);
  assert.equal(w.core.snapshot().status.last_sweep!.checked, 1002);
  assert.equal(w.core.snapshot().status.last_sweep!.missing, 1000);
  assert.deepEqual(w.core.decisions(null, 50, null).decisions, []);

  w.devel.limma = sha("d");
  w.feed.unshift({ package: "limma", sha: sha("d") });
  await w.pass(10 * MINUTE);
  const [found] = w.decisions("would-build");
  assert.deepEqual([found!.package, found!.stream, found!.sha, found!.reason, found!.signal], ["limma", "devel", sha("d"), "commit", "feed"]);

  w.devel.edgeR = sha("e"); // never in the feed
  await w.pass(9 * HOUR);
  assert.deepEqual(w.decisions("would-build").map((d) => [d.package, d.signal]), [["edgeR", "sweep"], ["limma", "feed"]]);
  assert.equal(w.dispatches.length, 0);

  const report = w.core.dryRunReport();
  assert.equal(report.would_build_duplicates, 0);
  const devel = report.commits.find((r) => r.stream === "devel")!;
  assert.deepEqual([devel.commits, devel.seen_by_both, devel.missed_by_feed], [2, 1, 1]);
});

test("the feed is a hint: git decides, and a wrong hint is looked up once", async () => {
  const w = new World();
  await w.pass(HOUR);
  w.feed = [{ package: "limma", sha: sha("9") }]; // e.g. an older commit with a later date
  const before = w.gitRequests;
  await w.pass(30 * MINUTE);
  assert.equal(w.gitRequests - before, 1);
  assert.equal(w.decisions("would-build").length, 0);
  assert.equal(w.core.dryRunReport().feed_named_a_commit_that_was_not_the_head, 1);
});

test("a commit the sweep found first is credited when the feed catches up", async () => {
  const w = new World();
  await w.pass(HOUR);
  w.devel.edgeR = sha("e");
  await w.pass(4 * HOUR);
  w.feed.unshift({ package: "edgeR", sha: sha("f") }, { package: "edgeR", sha: sha("e") });
  await w.pass(5 * MINUTE);
  const devel = w.core.dryRunReport().commits.find((r) => r.stream === "devel")!;
  assert.deepEqual([devel.seen_by_both, devel.missed_by_feed], [1, 0]);
});

test("live: dispatches only build-list packages, with the inputs build-package.yml takes", async () => {
  const w = await live({ buildList: ["limma"] });
  w.devel.limma = sha("d");
  w.devel.edgeR = sha("e");
  await w.pass(4 * HOUR);
  assert.equal(w.dispatches.length, 1);
  const id = w.attempts()[0].id;
  assert.match(id, /^limma-dddddddd-[0-9a-f]{8}$/);
  assert.deepEqual(w.dispatches[0], { ref: "main", inputs: { repository: "https://git.bioconductor.org/packages/limma", ref: sha("d"), branch: "devel", run_id: id } });
  assert.deepEqual(w.decisions("would-build").map((d) => d.package), ["edgeR"]);
});

test("a package's own failure is not retried; an infrastructure failure is, once", async () => {
  const w = await live();
  w.devel.limma = sha("d");
  await w.pass(4 * HOUR);
  w.finish(w.runs[0]!, "failure", ownError);
  await w.pass(5 * HOUR);
  assert.equal(w.attempts()[0].verdict, "failed");
  assert.equal(w.dispatches.length, 1);

  w.devel.limma = sha("e");
  await w.pass(4 * HOUR);
  w.finish(w.runs[1]!, "failure", lostRunner);
  await w.pass(HOUR);
  assert.equal(w.dispatches.length, 3);
  assert.deepEqual([w.attempts()[2].reason, w.attempts()[2].retry_of, w.attempts()[2].sha], ["retry", w.attempts()[1].id, sha("e")]);
  w.finish(w.runs[2]!, "cancelled", []);
  await w.pass(9 * HOUR);
  assert.equal(w.attempts()[2].verdict, "infrastructure");
  assert.equal(w.dispatches.length, 3);
});

test("a run that ends before its failing job is reported is judged from GitHub's job list", async () => {
  const w = await live();
  w.devel.limma = sha("d");
  await w.pass(4 * HOUR);
  const run = w.runs[0]!;
  w.jobs = [{ id: 7, run_id: run.id, run_attempt: 1, status: "completed", started_at: null, completed_at: null, ...ownError[0] }];
  w.finish(run, "failure"); // no job event has arrived
  await w.pass(HOUR);
  assert.equal(w.attempts()[0].verdict, "failed");
  assert.equal(w.dispatches.length, 1);
});

test("a newer commit replaces a queued one, and waits for the package's current run", async () => {
  const w = await live();
  w.devel.limma = sha("d");
  await w.pass(4 * HOUR);
  w.devel.limma = sha("e");
  await w.pass(4 * HOUR);
  w.devel.limma = sha("f");
  await w.pass(4 * HOUR);
  assert.deepEqual(w.attempts().map((a) => a.state), ["running", "superseded", "queued"]);
  assert.equal(w.core.snapshot().queue[0]!.waits_for, "this package's current run");
  w.finish(w.runs[0]!, "success");
  await w.pass(2 * MINUTE);
  assert.deepEqual(w.dispatches.map((d) => d.inputs.ref), [sha("d"), sha("f")]);
});

test("never more active runs than the setting; paused holds all but manual builds; dry-run holds everything", async () => {
  const w = await live();
  w.core.setSettings({ max_active: 1, paused: true });
  w.devel.limma = sha("d");
  w.devel.edgeR = sha("e");
  await w.pass(4 * HOUR);
  assert.equal(w.dispatches.length, 0);
  await w.core.buildNow("edgeR", "devel");
  await w.pass(MINUTE);
  assert.deepEqual(w.dispatches.map((d) => d.inputs.ref), [sha("e")]);
  w.core.setSettings({ paused: false });
  await w.pass(MINUTE);
  assert.equal(w.dispatches.length, 1);
  w.core.setSettings({ mode: "dry-run" });
  w.finish(w.runs[0]!, "success");
  await w.pass(HOUR);
  assert.equal(w.dispatches.length, 1);
  w.core.setSettings({ mode: "live" });
  await w.pass(MINUTE);
  assert.equal(w.dispatches.length, 2);
});

test("an unanswered dispatch that did start is adopted, not repeated", async () => {
  const w = await live();
  w.onDispatch = (inputs) => {
    w.start(inputs.run_id); // it started, but the answer got lost
    throw new DOMException("timed out", "TimeoutError");
  };
  w.devel.limma = sha("d");
  await w.pass(4 * HOUR);
  assert.equal(w.dispatches.length, 1);
  assert.deepEqual([w.attempts()[0].state, w.attempts()[0].run_id], ["running", 1000]);
});

test("an unanswered dispatch is only given up on when GitHub's list shows no run, then retried once", async () => {
  const w = await live();
  w.onDispatch = () => new Response("bad gateway", { status: 502 });
  w.githubDown = true;
  w.devel.limma = sha("d");
  await w.pass(4 * HOUR);
  assert.deepEqual(w.attempts().map((a) => a.state), ["dispatching"], "unknown stays unknown while GitHub cannot be asked");
  w.githubDown = false;
  await w.pass(HOUR);
  assert.deepEqual(w.attempts().map((a) => [a.reason, a.verdict]), [["commit", "dispatch-error"], ["retry", "dispatch-error"]]);
  await w.pass(9 * HOUR);
  assert.equal(w.dispatches.length, 2);
});

test("a run that appears after it was given up on cancels its queued retry", async () => {
  const w = await live();
  w.onDispatch = () => new Response("", { status: 502 });
  w.devel.limma = sha("d");
  await w.pass(3 * HOUR + 10 * MINUTE);
  for (let i = 0; w.attempts().length < 2 && i < 100; i++) {
    if (w.attempts()[0]?.next_check) w.core.setSettings({ paused: true });
    await w.pass(MINUTE);
  }
  w.core.onRun(w.start(w.attempts()[0].id));
  assert.deepEqual(w.attempts().map((a) => a.state), ["running", "superseded"]);
  w.core.setSettings({ paused: false });
  await w.pass(5 * MINUTE);
  assert.equal(w.dispatches.length, 1);
});

test("a refused credential keeps the queue and backs off; a refused build is a dispatch error", async () => {
  const w = await live();
  w.onDispatch = () => Response.json({ message: "Bad credentials" }, { status: 401 });
  w.devel.limma = sha("d");
  await w.pass(4 * HOUR);
  assert.equal(w.attempts().length, 1);
  assert.equal(w.attempts()[0].state, "queued");
  assert.match(w.core.snapshot().status.alerts.join(), /Bad credentials/);
  const tries = w.dispatches.length;
  w.onDispatch = () => Response.json({ message: "Unexpected inputs" }, { status: 422 });
  await w.pass(HOUR);
  assert.equal(w.dispatches.length - tries, 2);
  assert.deepEqual(w.attempts().map((a) => a.verdict), ["dispatch-error", "dispatch-error"]);
});

test("webhooks: repeated and out-of-order events, a job before its run, and a re-run", async () => {
  const w = await live();
  w.onDispatch = (inputs) => { w.start(inputs.run_id); return new Response(null, { status: 204 }); };
  w.devel.limma = sha("d");
  for (let i = 0; !w.dispatches.length && i < 300; i++) await w.pass(MINUTE);
  const run = w.runs[0]!;
  const job = { id: 5, run_id: run.id, run_attempt: 1, name: "build / Source pkg and vignettes", status: "in_progress", conclusion: null, started_at: new Date(w.now).toISOString(), completed_at: null };
  w.core.onJob(job); // before anything has said which run is ours
  w.core.onRun({ ...run, status: "in_progress" });
  const cell = () => w.core.snapshot().inflight[0]!.cells[0]!.state;
  assert.equal(cell(), "running");
  w.core.onJob({ ...job, status: "queued" });
  assert.equal(cell(), "running");
  w.core.onRun({ ...run, status: "completed", conclusion: "success" });
  w.core.onRun({ ...run, status: "in_progress" });
  w.core.onRun({ ...run, status: "completed", conclusion: "success" });
  assert.equal(w.attempts()[0].state, "finished");
  w.core.onRun({ ...run, run_attempt: 2, status: "queued" });
  assert.deepEqual([w.attempts()[0].state, w.attempts()[0].run_attempt, w.attempts()[0].verdict], ["running", 2, null]);
  w.core.onRun({ ...run, id: 77, display_title: "x@y [someone-elses]", status: "completed" });
  assert.equal(w.attempts().length, 1);
});

test("missed webhooks: a silent run is looked up", async () => {
  const w = await live();
  w.devel.limma = sha("d");
  await w.pass(4 * HOUR);
  Object.assign(w.runs[0]!, { status: "completed", conclusion: "success" });
  await w.pass(15 * MINUTE);
  assert.deepEqual([w.attempts()[0].state, w.attempts()[0].verdict], ["finished", "passed"]);
});

test("a run deleted on GitHub gives its slot back", async () => {
  const w = await live();
  w.devel.limma = sha("d");
  await w.pass(4 * HOUR);
  w.runs = [];
  await w.pass(15 * MINUTE);
  assert.deepEqual([w.attempts()[0].state, w.attempts()[0].detail], ["finished", "the run was deleted on GitHub"]);
  await w.pass(HOUR);
  assert.equal(w.dispatches.length, 1);
});

test("a feed problem stays on show until the feed is read again", async () => {
  const w = new World();
  await w.pass(HOUR);
  const answer = w.answer.bind(w);
  w.answer = (url, init) => (url.includes("gitlog.xml") ? new Response("", { status: 500 }) : answer(url, init));
  await w.pass(6 * MINUTE);
  await w.core.tick(); // nothing due
  assert.match(w.core.snapshot().status.alerts.join(), /the devel feed answered 500/);
  w.answer = answer;
  await w.pass(6 * MINUTE);
  assert.deepEqual(w.core.snapshot().status.alerts, []);
});

test("delivery: pending, then undelivered after the grace period, then delivered", async () => {
  const w = await live();
  w.devel.limma = sha("d");
  await w.pass(4 * HOUR);
  w.finish(w.runs[0]!, "success");
  await w.pass(5 * MINUTE);
  assert.equal(w.attempts()[0].delivery, "pending");
  await w.pass(HOUR);
  assert.equal(w.attempts()[0].delivery, "undelivered");
  w.receipts["1000-1"] = "stored";
  await w.pass(HOUR);
  assert.deepEqual([w.attempts()[0].delivery, w.attempts()[0].next_check], ["delivered", null]);
});

test("epoch: every package of the stream is wanted again, once", async () => {
  const w = await live();
  await w.core.bumpEpoch("devel");
  await w.pass(5 * HOUR);
  assert.deepEqual(w.dispatches.map((d) => [d.inputs.ref, d.inputs.branch]), [[sha("b"), "devel"], [sha("a"), "devel"]]);
  assert.deepEqual(w.attempts().map((a) => [a.reason, a.epoch]), [["epoch", 2], ["epoch", 2]]);
});

test("manual: the same commit builds again; other packages are refused; dry run only records", async () => {
  const w = await live({ buildList: ["limma"] });
  await w.core.buildNow("limma", "devel");
  await w.pass(MINUTE);
  assert.deepEqual(w.dispatches.map((d) => d.inputs.ref), [sha("a")]);
  assert.throws(() => w.core.buildNow("edgeR", "devel"), /build-list/);
  w.core.setSettings({ mode: "dry-run" });
  assert.equal((await w.core.buildNow("limma", "release")).id, null);
  await w.pass(HOUR);
  assert.equal(w.dispatches.length, 1);
});

test("live needs a token, and settings are checked", () => {
  const w = new World({ token: undefined as unknown as string });
  assert.throws(() => w.core.setSettings({ mode: "live" }), /GITHUB_DISPATCH_TOKEN/);
  assert.throws(() => w.core.setSettings({ mode: "on" }), /dry-run/);
  assert.throws(() => w.core.setSettings({ max_active: 1000 }), /max_active/);
  assert.throws(() => w.core.setSettings({}), /nothing/);
  assert.equal(w.core.snapshot().status.mode, "dry-run");
});

test("a new release branch starts from baselines, and is only applied by a person", async () => {
  const w = await live();
  await w.core.setVersions({ release: "3.25", devel: "3.26" });
  assert.match(w.core.snapshot().status.alerts.join(), /still uses 3\.25 and 3\.26/);
  await w.pass(HOUR);
  assert.equal(w.core.branch("release"), "RELEASE_3_25");
  assert.equal(w.dispatches.length, 0);
});

test("a git server in trouble stops the sweep where it is", async () => {
  const w = new World();
  const answer = w.answer.bind(w);
  w.answer = (url, init) => (url.startsWith("https://git.") ? new Response("", { status: 503 }) : answer(url, init));
  await w.core.tick();
  assert.equal(w.core.snapshot().status.sweep!.checked, 0);
  assert.match(w.core.snapshot().status.alerts.join(), /failed for 100 of 100/);
  assert.ok(w.core.nextDue() >= w.now + 5 * MINUTE);
  w.answer = answer;
  await w.pass(HOUR);
  assert.deepEqual(w.core.snapshot().status.alerts, []);
  assert.equal(w.core.snapshot().status.last_sweep!.checked, 1002);
});

test("the build list names packages, each once", async () => {
  const { default: list } = await import("../build-list.json", { with: { type: "json" } });
  const { isPackageName } = await import("../src/sources.ts");
  assert.ok((list as string[]).every(isPackageName));
  assert.equal(new Set(list).size, list.length);
});
