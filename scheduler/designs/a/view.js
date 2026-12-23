// Design A, the data: every job that has a machine or waits for one, and the machines' last 24 hours.
import { PLATFORMS, HOUR, nineInTen } from "../data.js";
import { listed } from "../shared.js";

export function view(world, params = {}) {
  const common = { now: world.now, problems: world.problems() };
  if (params.package) return { ...common, package: world.package(params.package) };
  if (params.show || params.cause) return { ...common, list: listed(world, params) };
  const tuple = (j) => [j.build.package, j.build.stream, j.kind, j.arch, Math.round(j.ready_at), j.started_at];
  // How long the jobs of the last hour waited, counting those that still do.
  const waits = (p) => [...[...world.ended, ...world.running].filter((j) => j.platform === p && j.started_at > world.now - HOUR), ...world.waiting[p]].map((j) => (j.started_at ?? world.now) - j.ready_at);
  return {
    ...common, limits: world.limits, usual: world.usual(), counts: world.counts(), queue: world.queueOutlook(),
    // By id, so that an update names only the jobs that changed.
    jobs: Object.fromEntries([...world.running, ...PLATFORMS.flatMap((p) => world.waiting[p])].map((j) => [j.id, tuple(j)])),
    waited: Object.fromEntries(PLATFORMS.map((p) => [p, waits(p).length ? Math.round(nineInTen(waits(p)) / 60000) * 60000 : null])),
    history: world.history.map((x) => [x.at, ...PLATFORMS.flatMap((p) => [x.running[p], x.waiting[p]])]),
    next: world.queue.slice(0, 8).map((b) => [b.package, b.stream, Math.round(b.queued_at)]),
    last: listed(world, { show: "finished" }).rows.slice(0, 8),
  };
}
