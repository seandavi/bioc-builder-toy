// Design D, the data: counts of builds and of jobs, short previews of the lists, and one page per package.
import { JOBS, PLATFORMS, HOUR, MIN, nineInTen } from "../data.js";
import { listed, slowAfter } from "../shared.js";

const PREVIEW = { building: 5, finished: 5, waiting: 3, held: 5 }; // entries on the front page; the rest is a list away
export const LONG_WAIT = HOUR; // a job that waits longer than this for a machine is held up

/**
 * What holds a build up: of its jobs that run much longer than usual, wait over an hour for a machine,
 * or wait for a platform that has none (`down`), the one that has done so longest. Otherwise null.
 */
export function heldBy(jobs, usual, now, down) {
  return jobs.filter((j) => j.ready_at && !j.finished_at)
    .map((j) => ({ kind: j.kind, arch: j.arch, from: j.started_at ?? j.ready_at, runs: Boolean(j.started_at) }))
    .filter((j) => now - j.from > (j.runs ? slowAfter(usual[j.kind]) : JOBS[j.kind].platform === down ? MIN / 2 : LONG_WAIT))
    .sort((a, b) => a.from - b.from)[0] ?? null;
}
export const downPlatform = (problems) => (problems.some((p) => p.id === "macs") ? "macos" : null);

export function view(world, params = {}) {
  const problems = world.problems(), usual = world.usual();
  const held = world.active.map((b) => ({ b, by: heldBy(b.jobs, usual, world.now, downPlatform(problems)) })).filter((x) => x.by).sort((x, y) => x.by.from - y.by.from);
  const common = { now: world.now, problems, counts: { ...world.counts(), held: held.length }, limits: world.limits, feedAt: world.feedAt };
  const heldRow = ({ b, by }) => [b.package, b.stream, by.kind, by.arch, Math.round(by.from), by.runs, ...usual[by.kind]];
  const byId = (list, build, row) => Object.fromEntries(list.map((x) => [build(x).id, row(x)]));

  if (params.package) return { ...common, queue: world.queueOutlook(), package: world.package(params.package) };
  if (params.show === "all") return common; // the names are a file of their own
  // ponytail: no pages, 100 at most; over 100 held-up builds are one problem, not 100.
  if (params.show === "held") return { ...common, held: byId(held.slice(0, 100), (x) => x.b, heldRow) };
  if (params.show || params.cause) return { ...common, list: listed(world, params) };

  const entry = (b) => { const x = world.line(b); return [x.package, x.stream, x.result, x.done, x.total, x.finished_at ?? x.started_at ?? x.queued_at, x.cause, [...new Set(b.jobs.filter((j) => j.started_at && !j.finished_at).map((j) => j.kind))]]; };
  const same = (b) => b;
  // Every job waits a few seconds for its machine, which does not count.
  const waits = (p) => world.waiting[p].filter((j) => world.now - j.ready_at >= MIN / 2);
  const macWaits = [...[...world.ended, ...world.running].filter((j) => j.platform === "macos" && j.started_at > world.now - HOUR), ...world.waiting.macos].map((j) => (j.started_at ?? world.now) - j.ready_at);
  return {
    ...common, queue: world.queueOutlook(),
    // Platform -> jobs running, jobs waiting for a machine, since when the first of them waits.
    jobs: Object.fromEntries(PLATFORMS.map((p) => [p, [world.running.filter((j) => j.platform === p).length, waits(p).length, waits(p).length ? Math.round(waits(p)[0].ready_at) : null]])),
    mac_wait: macWaits.length ? Math.round(nineInTen(macWaits) / MIN) * MIN : null, // nine in ten macOS jobs of the last hour waited less
    // Running and waiting, every quarter of an hour: builds, then the jobs of each platform.
    history: { builds: [world.history.map((x) => x.builds), world.history.map((x) => x.queued)], ...Object.fromEntries(PLATFORMS.map((p) => [p, [world.history.map((x) => x.running[p]), world.history.map((x) => x.waiting[p])]])) },
    held: byId(held.slice(0, PREVIEW.held), (x) => x.b, heldRow),
    waiting: byId(world.queue.slice(0, PREVIEW.waiting), same, entry),
    building: byId(world.active.slice(-PREVIEW.building), same, entry),
    finished: byId(world.select({ show: "finished" }).slice(0, PREVIEW.finished), same, entry),
  };
}
