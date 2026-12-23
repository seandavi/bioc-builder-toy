// Design C, the data: where every build is on its way, since when, and what each step usually takes.
import { JOBS, HOUR, median, nineInTen } from "../data.js";
import { listed } from "../shared.js";

// The steps in which a build can be. The three checks go on at the same time, so a build can be in several.
export const STEPS = ["turn", "source", "linux", "windows", "macos", "container", "delivery"];
const KINDS = { source: ["prepare", "source"], linux: ["linux", "advice"], windows: ["windows"], macos: ["macos"], container: ["container"], delivery: ["report", "deliver"] };
/** From when to when a build was in a step: null if it did not get there, `to` null if it is there now. */
export function stay(b, step) {
  if (step === "turn") return { from: b.queued_at, to: b.started_at };
  const jobs = b.jobs.filter((j) => j.ready_at && KINDS[step].includes(j.kind));
  if (!jobs.length) return null;
  const from = Math.min(...jobs.map((j) => j.ready_at));
  const between = !b.finished_at && ["source", "delivery"].includes(step) && jobs.length < 2; // its second job comes at once
  const done = step === "delivery" ? b.delivered_at : jobs.every((j) => j.finished_at) && !between ? Math.max(...jobs.map((j) => j.finished_at)) : null;
  return { from, to: done };
}
/** The step in which a build's failure happened. */
export const brokeAt = (b) => { const j = b.jobs.find((x) => x.cause && x.cause === b.cause); return j ? STEPS.find((step) => KINDS[step]?.includes(j.kind)) : null; };

/** Builds in a step, those that came first in front. */
const inStep = (world, step) => (step === "turn" ? world.queue : world.builds.filter((b) => b.started_at)).map((b) => ({ b, at: stay(b, step) })).filter(({ at }) => at && !at.to).sort((x, y) => x.at.from - y.at.from);
const row = ({ b, at }) => [b.package, b.stream, Math.round(at.from)];

const FIRST = 40; // of the line of waiting builds; the rest is only counted, by age

export function view(world, params = {}) {
  const common = { now: world.now, problems: world.problems() };
  if (params.package) return { ...common, package: withStays(world.package(params.package)), ...usualStays(world) };
  if (STEPS.includes(params.step)) {
    const min = (Number(params.min) || 0) * 60000, max = Number(params.max) * 60000 || Infinity;
    const all = inStep(world, params.step).filter(({ at }) => world.now - at.from >= min && world.now - at.from < max);
    const page = Math.max(1, Number(params.page) || 1);
    return { ...common, ...usualStays(world), rows: all.slice((page - 1) * 100, page * 100).map(row), total: all.length, page };
  }
  if (params.broke) {
    const all = world.builds.filter((b) => b.finished_at && b.cause && brokeAt(b) === params.broke && (!params.whose || (params.whose === "package") === (b.result === "failed"))).reverse();
    return { ...common, list: { total: all.length, page: 1, rows: all.slice(0, 100).map(world.line) } };
  }
  if (params.show || params.cause) return { ...common, list: listed(world, params) };

  const broke = Object.fromEntries(STEPS.map((step) => [step, [0, 0]]));
  for (const b of world.builds) if (b.finished_at && b.cause) broke[brokeAt(b)][b.result === "failed" ? 0 : 1]++;
  const line = inStep(world, "turn");
  return {
    ...common, ...usualStays(world), limits: world.limits, counts: world.counts(), queue: world.queueOutlook(), feedAt: world.feedAt, broke, macs: world.macs(),
    // Step -> build id -> [package, stream, since when].
    at: Object.fromEntries(STEPS.map((step) => [step, Object.fromEntries((step === "turn" ? line.slice(0, FIRST) : inStep(world, step)).map((x) => [x.b.id, row(x)]))])),
    line: BINS.map(([min, max]) => line.filter(({ at }) => world.now - at.from >= min * 60000 && world.now - at.from < max * 60000).length),
    last: listed(world, { show: "finished" }).rows.slice(0, 8),
  };
}

/** The rows of the picture, in minutes. */
export const BINS = [[0, 5], [5, 15], [15, 30], [30, 60], [60, 120], [120, 360], [360, Infinity]];

/** Per step: the middle stay of the last 24 hours, the one that nine in ten stay under, and how many came and went in the last hour. */
function usualStays(world) {
  const usual = {}, moved = {};
  for (const step of STEPS) {
    const stays = world.builds.map((b) => stay(b, step)).filter(Boolean);
    const took = stays.filter((x) => x.to).map((x) => x.to - x.from);
    usual[step] = [median(took), nineInTen(took)].map((ms) => ms && Math.round(ms / 5000) * 5000);
    moved[step] = [stays.filter((x) => x.from > world.now - HOUR).length, stays.filter((x) => x.to > world.now - HOUR).length];
  }
  return { usual, moved };
}
function withStays(p) {
  for (const x of p?.streams ?? []) x.builds[0].stays = Object.fromEntries(STEPS.map((step) => [step, stay(x.builds[0], step)]));
  return p;
}
export const kindsOf = (step) => KINDS[step].filter((kind) => kind in JOBS);
