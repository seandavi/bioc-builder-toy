// Design B, the data: an index of the packages with something to tell, and one page per package.
import { listed } from "../shared.js";

const NEWEST = 60; // finished builds on the front page; the rest is a list away

export function view(world, params = {}) {
  const common = { now: world.now, problems: world.problems(), counts: world.counts(), limits: world.limits, macs: world.macs() };
  if (params.package) return { ...common, package: world.package(params.package) };
  if (params.show === "all") return common; // the names are a file of their own
  if (params.show || params.cause) return { ...common, list: listed(world, params) };
  const entry = (b) => { const x = world.line(b); return [x.package, x.stream, x.result, x.done, x.total, x.finished_at ?? x.started_at ?? x.queued_at, x.cause]; };
  const index = (builds) => Object.fromEntries(builds.map((b) => [b.id, entry(b)]));
  return {
    ...common, queue: world.queueOutlook(), usual_build: world.usualBuild(),
    building: index(world.active), waiting: index(world.queue.slice(0, 30)), finished: index(world.select({ show: "finished" }).slice(0, NEWEST)),
  };
}
