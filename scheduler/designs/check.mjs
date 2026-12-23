// node check.mjs: checks that the invented data keeps its promises, and measures what each design would send.
//
// Sizes are of the JSON that view.js makes, which is all that a page draws from. An update is the JSON
// merge patch (RFC 7396) between two views five seconds apart, over ten minutes of the invented world.

import assert from "node:assert/strict";
import { gzipSync } from "node:zlib";
import { createWorld, isToy, STATES, MIN } from "./data.js";

const VIEWS = { a: (await import("./a/view.js")).view, b: (await import("./b/view.js")).view, c: (await import("./c/view.js")).view, d: (await import("./d/view.js")).view };
const LISTS = { a: { show: "finished" }, b: { show: "finished" }, c: { step: "linux" }, d: { show: "finished" } };
const plain = (x) => JSON.parse(JSON.stringify(x));
const kb = (n) => `${(n / 1024).toFixed(1)} KB`;
const both = (value) => { const text = JSON.stringify(value); return [Buffer.byteLength(text), gzipSync(text).length]; };

function diff(from, to) {
  const patch = {};
  for (const key of Object.keys(from)) if (!(key in to)) patch[key] = null;
  for (const [key, value] of Object.entries(to)) {
    const old = from[key];
    if (JSON.stringify(old) === JSON.stringify(value)) continue;
    const isObject = (x) => x && typeof x === "object" && !Array.isArray(x);
    patch[key] = isObject(value) && isObject(old) ? diff(old, value) : value;
  }
  return patch;
}

const start = Date.UTC(2026, 11, 23, 15);
for (const state of STATES) {
  const world = createWorld(state, start);
  const macs = world.running.filter((j) => j.platform === "macos").length;
  assert(world.running.length <= 500 && macs <= 50, "GitHub's limits");
  assert(world.builds.every((b) => !b.cause || isToy(b.package)), "only made-up packages fail");
  if (state === "quiet") assert(world.active.length <= 3 && !world.queue.length);
  if (state === "busy") assert(world.active.length >= 80 && world.running.length > 440 && macs === 50 && world.waiting.macos.length > 20);
  if (state === "release") assert(world.queue.length > 3000 && world.queueOutlook().empty_in);
  if (state === "trouble") assert(macs === 0 && world.problems().length === 3 && world.problems().every((p) => p.count >= 10));
  const { held, counts, jobs: machines } = VIEWS.d(world);
  const since = Object.values(held).map((x) => x[4]);
  assert(since.every((at, i) => !i || since[i - 1] <= at), "what is held up is listed longest first");
  assert.equal(counts.held > 0, state !== "quiet");
  if (state === "trouble") assert(counts.held > counts.macs && counts.waiting === 0 && machines.macos[1] > 0, "every build that needs a Mac is held up, and none waits to start");
  assert.equal(createWorld("quiet", start, { builds: 0 }).active.length, 0);

  const jobs = world.running.length + world.waiting.macos.length + world.waiting.windows.length + world.waiting.linux.length;
  console.log(`\n${state}: ${world.active.length} builds, ${world.running.length} jobs running (${macs} macOS), ${jobs - world.running.length} waiting for a machine, ${world.queue.length} builds waiting`);
  const names = Object.keys(VIEWS);
  const before = {}, sent = {};
  for (const name of names) { before[name] = plain(VIEWS[name](world)); sent[name] = []; }
  const first = { ...before };
  for (let i = 1; i <= 120; i++) {
    world.advance(start + i * 5000);
    for (const name of names) { const next = plain(VIEWS[name](world)); sent[name].push(both(diff(before[name], next))); before[name] = next; }
  }
  for (const name of names) {
    const total = (k) => sent[name].reduce((n, x) => n + x[k], 0);
    const [raw, zip] = both(first[name]);
    const [page] = both(VIEWS[name](world, { package: "limma" })), [list] = both(VIEWS[name](world, LISTS[name]));
    console.log(`  ${name}  front page ${kb(raw)}, ${kb(zip)} gzipped | update every 5 s ${kb(total(0) / 120)} on average, ${kb(Math.max(...sent[name].map((x) => x[0])))} at most; ${kb(total(0) / 10)} a minute, ${kb(total(1) / 10)} gzipped | a package ${kb(page)} | a list ${kb(list)}`);
  }
}
const names = both((await import("./names.js")).default);
console.log(`\nnames for the search: ${kb(names[0])}, ${kb(names[1])} gzipped`);
