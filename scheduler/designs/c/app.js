// Design C: the page is the way of a commit, step by step. The lower a build stands in a step, the longer it has been there.
import { CAUSES, HOUR, MIN } from "../data.js";
import * as s from "../shared.js";
import { view, STEPS, BINS, kindsOf } from "./view.js";
const { h, num, plural, to, params } = s;

const WORDS = {
  turn: ["Waits for its turn", "The commit was seen. A build starts when one of the places for builds is free."],
  source: ["Source package", "The code and its manual are packed into one file."],
  linux: ["Linux", "Built and checked, with advice on style."],
  windows: ["Windows", "Built and checked."],
  macos: ["macOS", "Built and checked, release only. No other machines are so scarce."],
  container: ["Container images", "A ready-made copy for Bioconductor's Linux images."],
  delivery: ["Delivery", "The report goes to the registry, which confirms it."],
};
const CHECKS = ["linux", "windows", "macos"];
/** Where on the way a problem shows, and in what words. */
const FLAGS = { macs: { step: "macos", text: "GitHub gives no Macs" }, download: { step: "windows", text: "Same error in many builds" }, registry: { step: "delivery", text: "The registry does not answer" } };
const MOST = 60; // marks in one cell; the number says how many there are

/** Later than this a build is called late in a step: twice what nine in ten need, and at least 15 minutes. */
const lateAfter = (usual) => Math.max(15 * MIN, 2 * (usual?.[1] ?? 0));
const binName = ([min, max]) => (min === 0 ? "under 5 min" : max === Infinity ? "over 6 h" : min >= 60 ? `${min / 60} to ${max / 60} h` : `${min} to ${max} min`);

function overview(d) {
  const at = Object.fromEntries(STEPS.map((step) => [step, Object.values(d.at[step]).map(([name, stream, from]) => ({ package: name, stream, from, age: s.now() - from }))]));
  const count = (step) => (step === "turn" ? d.counts.waiting : at[step].length);
  const cells = Object.fromEntries(STEPS.map((step) => [step, BINS.map(([min, max], i) => {
    const here = at[step].filter((x) => x.age >= min * MIN && x.age < max * MIN);
    const late = step === "turn" ? 0 : here.filter((x) => x.age > lateAfter(d.usual[step])).length;
    return { n: step === "turn" ? d.line[i] : here.length, late };
  })]));
  // Rows that are empty in every step are left out at the bottom.
  const depth = Math.max(4, 1 + BINS.findLastIndex((_, i) => STEPS.some((step) => cells[step][i].n)));
  const held = STEPS.filter((step) => step !== "turn").flatMap((step) => at[step].filter((x) => x.age > lateAfter(d.usual[step])).map((x) => ({ ...x, step }))).sort((a, b) => b.age - a.age);
  const under = d.counts.building;
  return [
    h("section", {}, h("h1", { tabindex: "-1" }, under || d.counts.waiting ? [`${plural(under, "build")} ${under === 1 ? "is" : "are"} on the way`, d.counts.waiting ? `, ${num(d.counts.waiting)} ${d.counts.waiting === 1 ? "waits" : "wait"} to start` : ""] : "Nothing is on the way right now"),
      h("p", { class: "lead" }, under ? "" : "That is normal: a build starts when a package gets a new commit. ", `New commits were last looked for ${s.ago(d.feedAt)}. In the last 24 hours ${num(d.counts.passed)} builds passed, ${num(d.counts.failed)} failed, and ${num(d.counts.stopped)} stopped for a reason outside the package.`)),
    h("section", { class: "intro" }, s.about("This page follows every commit step by step: it waits for its turn, is packed, checked, made into container images, and its report is delivered."), s.searchForm()),
    s.problemList(d.problems, { macs: [to({ step: "macos" }), "See the builds that wait"], download: [to({ cause: "download" }), "See these builds"], registry: [to({ show: "undelivered" }), "See these builds"] }),
    h("section", { class: "live", "aria-labelledby": "way-h" }, h("h2", { id: "way-h" }, "Where every build is, and for how long"),
      h("div", { class: `flow d${depth}` },
        h("div", { class: "scale", "aria-hidden": "true" }, h("p", { class: "fine" }, "In this step for"), BINS.slice(0, depth).map((bin) => h("p", {}, binName(bin)))),
        h("p", { class: "bracket", "aria-hidden": "true" }, "Checks: these three go on at the same time, so one build can be in all of them"),
        h("ol", { class: "steps" }, STEPS.map((step, i) => stepColumn(step, i, d, cells[step].slice(0, depth), count(step))))),
      h("p", { class: "note" }, "The shaded part is how long the step usually takes: nine in ten builds of the last 24 hours were through by then. Every number is a link to the builds behind it.")),
    s.legend([
      [h("i", { class: "build" }), "a build", "in this step now"],
      [h("i", { class: "build late" }), "late", "in this step for over twice as long as the shaded part, and over 15 minutes"],
      [h("i", { class: "band" }), "usual", "nine in ten builds are through by then"],
      [s.mark("failed"), "failed", "an error in the package itself, for its developers to look at"],
      [s.mark("stopped"), "stopped", "a machine or a download failed, not the package"]]),
    held.length > 0 && h("section", { class: "live", "aria-labelledby": "held-h" }, h("h2", { id: "held-h" }, `Held up: ${num(held.length)}`), h("p", { class: "note" }, "Longest first. Builds that are late in a step, whatever the reason."),
      h("ol", { class: "held" }, held.slice(0, 9).map((x) => h("li", {}, h("i", { class: "build late" }), s.packageLink(x), " ", s.streamTag(x.stream), h("span", { class: "fine" }, `${WORDS[x.step][0]}, for ${s.span(x.age)}. Usually ${s.span(d.usual[x.step][0] ?? 0)}.`))))),
    h("section", { "aria-labelledby": "pace-h" }, h("h2", { id: "pace-h" }, "The line before the first step"), h("p", { class: "lead" }, s.outlook(d.queue, d.limits.builds))),
    h("section", { "aria-labelledby": "out-h" }, h("h2", { id: "out-h" }, "At the end of the way, last 24 hours"),
      h("ul", { class: "tallies" }, ["passed", "failed", "stopped", "undelivered"].map((name) => h("li", {}, h("a", { href: to({ show: name }) }, s.mark(name), `${num(d.counts[name])} ${s.RESULTS[name][0]}`)))), s.buildList(d.last, d.last.length)),
  ];
}

function stepColumn(step, i, d, cells, count) {
  const [came, went] = d.moved[step];
  const [own, other] = d.broke[step];
  const [name, what] = WORDS[step];
  const usual = d.usual[step];
  const flag = d.problems.map((p) => FLAGS[p.id]).find((f) => f.step === step);
  return h("li", { class: `step ${CHECKS.includes(step) ? "check" : ""} ${step}` },
    h("div", { class: "head" }, h("h3", {}, h("a", { href: to({ step }) }, name)), h("p", { class: "big" }, num(count), h("span", { class: "visually-hidden" }, " builds here now")),
      flag && h("p", { class: "flag" }, s.mark("stopped"), flag.text), h("p", { class: "fine what" }, what, step === "macos" ? ` ${d.macs.taken} of ${d.limits.macos} are taken, ${plural(d.macs.waiting, "job")} ${d.macs.waiting === 1 ? "waits" : "wait"} for one.` : ""), h("p", { class: "fine rate" }, step !== "turn" && usual[1] ? [`Usually under ${s.span(usual[1])}`, h("br")] : null, `Last hour: ${num(came)} in, ${num(went)} out`)),
    h("ul", { class: "cells" }, cells.map(({ n, late }, k) => {
      const [min, max] = BINS[k];
      const isUsual = step !== "turn" && usual[1] && min * MIN < usual[1];
      return h("li", { class: `${isUsual ? "band" : ""} ${n ? "" : "none"}` }, n ? h("a", { href: to({ step, min, max: max === Infinity ? null : max }) },
        h("span", { class: "age" }, binName(BINS[k])), h("b", {}, num(n)), h("span", { class: "visually-hidden" }, `${n === 1 ? " build" : " builds"}${late ? `, ${late} of them late` : ""}`),
        h("span", { class: "marks", "aria-hidden": "true" }, Array.from({ length: Math.min(n, MOST) }, (_, m) => h("i", { class: m < late ? "build late" : "build" })), n > MOST ? h("span", { class: "fine" }, ` and ${num(n - MOST)} more`) : null))
        : h("span", { class: "visually-hidden" }, `${binName(BINS[k])}: none`));
    })),
    step === "turn" ? h("div", { class: "broke" }, h("p", { class: "fine" }, !count ? "No line at the moment" : d.queue.empty_in ? `At the present pace the line is empty in ${s.hours(d.queue)}` : "Too early to say how long the line takes"))
      : h("div", { class: "broke" }, h("p", { class: "fine" }, "Went wrong here, last 24 h"),
      own ? h("p", {}, h("a", { href: to({ broke: step, whose: "package" }) }, s.mark("failed"), `${num(own)} failed`)) : null, other ? h("p", {}, h("a", { href: to({ broke: step, whose: "other" }) }, s.mark("stopped"), `${num(other)} stopped`)) : null, !own && !other ? h("p", { class: "fine" }, "none") : null));
}

// ---- The builds behind a number ----

const back = () => h("p", { class: "crumb" }, h("a", { href: to() }, "← The whole way"));
function stepView(d) {
  const { step } = params;
  const bin = BINS.find(([min, max]) => String(min) === params.min && (max === Infinity ? !params.max : String(max) === params.max));
  const choice = (text, b) => h("li", {}, h("a", { href: to(b ? { step, min: b[0], max: b[1] === Infinity ? null : b[1] } : { step }), "aria-current": bin === b ? "page" : null }, text));
  return [h("section", {}, back(), h("h1", { tabindex: "-1" }, `${WORDS[step][0]}: ${plural(d.total, "build")}${bin ? `, there for ${binName(bin)}` : ""}`),
    h("p", { class: "lead" }, WORDS[step][1], d.usual[step][0] ? ` Half of all builds are through in ${s.span(d.usual[step][0])}, nine in ten in ${s.span(d.usual[step][1])}.` : ""),
    h("ul", { class: "tallies", "aria-label": "Time in this step" }, choice("Any time", undefined), BINS.map((b) => choice(binName(b), b)))),
    h("section", { class: "live" }, !d.rows.length ? h("p", { class: "empty" }, "None at the moment.") : s.table(h("table", { class: "list" }, h("caption", { class: "visually-hidden" }, "Builds in this step, the longest there first"),
      h("thead", {}, h("tr", {}, ["Package", "In this step for", "Since"].map((t) => h("th", { scope: "col" }, t)))),
      h("tbody", {}, d.rows.map(([name, stream, from]) => { const late = step !== "turn" && s.now() - from > lateAfter(d.usual[step]); return h("tr", {}, h("th", { scope: "row" }, s.packageLink({ package: name }), " ", s.streamTag(stream)), h("td", {}, h("i", { class: late ? "build late" : "build" }), s.since(from), late ? ", late" : ""), h("td", { class: "fine" }, s.time(from, s.hourOf(from)))); })))),
    d.total > 100 && h("nav", { class: "pages", "aria-label": "Pages" }, d.page > 1 && h("a", { href: to({ step, min: params.min, max: params.max, page: d.page - 1 }) }, "Previous 100"), h("span", {}, `${num(d.page * 100 - 99)} to ${num(d.page * 100 - 100 + d.rows.length)} of ${num(d.total)}`), d.page * 100 < d.total && h("a", { href: to({ step, min: params.min, max: params.max, page: d.page + 1 }) }, "Next 100")))];
}
const LISTS = { passed: "Passed in the last 24 hours", failed: "Failed in the last 24 hours", stopped: "Stopped in the last 24 hours, not because of the package", undelivered: "Finished, but not delivered to the registry", building: "On the way now", waiting: "Waiting for their turn", finished: "Finished in the last 24 hours" };
const listView = (d) => [h("section", {}, back(), h("h1", { tabindex: "-1" }, params.broke in WORDS ? `Went wrong in the step “${WORDS[params.broke][0]}”${params.whose === "package" ? ", because of the package" : params.whose ? ", not because of the package" : ""}` : params.cause in CAUSES ? CAUSES[params.cause].title : LISTS[params.show] ?? LISTS.finished), h("p", { class: "lead" }, `${plural(d.list.total, "build")}.`)),
  h("section", { class: "live" }, s.buildList(d.list.rows, d.list.total, d.list.page)), s.legend(s.resultLegend("running", "passed", "failed", "stopped"))];

// ---- One package: its own way ----

function packageView(d) {
  const p = d.package;
  if (!p) return [back(), s.notFound(params.package), s.searchForm()];
  const streams = [...p.streams].sort((a, b) => b.builds[0].queued_at - a.builds[0].queued_at);
  return [h("section", {}, back(), h("h1", { tabindex: "-1" }, `The way of ${p.package}`)), ...streams.map((x) => way(x, p, d)),
    s.legend([["done", "done", "this step went well"], ["here", "here now", "a build can be at several checks at once"], ["ahead", "still to come", "needs the steps before it"], ["failed", "failed", "an error in the package"], ["stopped", "stopped", "a machine or a download failed, not the package"], ["skipped", "left out", "this build does not need the step"]]
      .map(([state, ...words]) => [h("i", { class: `dot ${state}` }), ...words]), "What the points mean"), s.searchForm()];
}
function way(x, p, d) {
  const b = x.builds[0];
  const point = (state, name, words, inside) => h("li", { class: `point ${state}` }, h("i", { class: `dot ${state}` }), h("div", {}, h("h3", {}, name), h("p", {}, words), inside));
  const step = (key) => {
    const at = b.stays[key];
    const jobs = key === "turn" ? [] : b.jobs.filter((j) => kindsOf(key).includes(j.kind));
    if (key !== "turn" && !jobs.length) return b.jobs.length ? point("skipped", WORDS[key][0], key === "macos" ? "Not built for devel: the packages it needs are not made for macOS yet." : "Not reached.") : null;
    const bad = jobs.find((j) => j.cause);
    const usual = d.usual[key][0] !== null ? `, usually ${s.span(d.usual[key][0])}` : "";
    const waits = jobs.filter((j) => j.ready_at && !j.started_at).length;
    const state = !at ? "ahead" : !at.to ? "here" : bad ? (CAUSES[bad.cause].own ? "failed" : "stopped") : "done";
    const words = !at ? "Still to come." : !at.to ? [h("strong", {}, `Here now, for ${s.since(at.from)}`), key === "turn" ? `, number ${num(x.place)} in line.` : `${usual}.`, waits ? ` ${plural(waits, "job")} ${waits === 1 ? "waits" : "wait"} for a machine.` : "", key === "delivery" && s.late(b) ? " The registry does not answer." : ""] : `Took ${s.span(at.to - at.from)}${key === "turn" ? "" : usual}.`;
    return point(state, WORDS[key][0], words, h("div", {}, bad ? h("p", {}, s.mark(CAUSES[bad.cause].own ? "failed" : "stopped"), CAUSES[bad.cause].title, CAUSES[bad.cause].own ? "." : ". Not the package's fault.") : null,
      jobs.some((j) => j.started_at) ? h("p", { class: "logs fine" }, "Logs: ", jobs.filter((j) => j.started_at).map((j, i) => [i ? ", " : "", s.outside("the job's log on GitHub", `Log: ${s.jobName(j.kind, j.arch)}`, s.jobName(j.kind, j.arch).replace(/^Build and check on /, ""))])) : null));
  };
  return h("section", { class: "live" }, h("h2", {}, s.STREAM_NAMES[x.stream]), h("p", { class: "answer" }, h("strong", {}, s.mark(s.stateOf(b)), s.answer(b, p.usual_build, x.place))),
    b.jobs.length || !b.started_at ? h("ol", { class: "way" }, point("done", "Commit seen", [s.outside("the commit on code.bioconductor.org", `Commit ${b.sha}`, b.sha), " ", h("q", {}, b.subject), `, made ${s.ago(b.committed_at)}, seen ${s.ago(b.queued_at)}.`]), step("turn"), step("source"),
      b.started_at ? h("li", { class: "side" }, h("p", { class: "fine" }, "Checks, side by side"), h("ol", {}, CHECKS.map(step))) : null, step("container"), step("delivery"))
      : s.commitLine(b));
}

s.start("Flow", view, (d) => ("package" in d ? packageView(d) : d.rows ? stepView(d) : d.list ? listView(d) : overview(d)));
