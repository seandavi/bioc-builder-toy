// Design A: the page is a picture of the machines. Who has one, who waits, and since when.
import { JOBS, CAUSES, MIN, HOUR } from "../data.js";
import * as s from "../shared.js";
import { view } from "./view.js";
const { h, num, plural, to, params } = s;

const LANES = {
  macos: { name: "macOS", what: "Scarcest: GitHub lends at most 50 Macs at a time. Only builds for the release version need one." },
  windows: { name: "Windows", what: "Every package is built and checked here once, or twice if it has compiled code." },
  linux: { name: "Linux", what: "Makes the source package, builds and checks it, makes container images and reports." },
};
const WAIT_SHOWN = 120; // squares of waiting jobs per platform; the number says how many there are

const squares = (n, kind) => Array.from({ length: n }, () => h("i", { class: kind }));
/** The square of a job tells whose it is under the mouse, and opens its package. Without a mouse the list behind the platform's name does the same. */
const jobSquares = (jobs, kind) => jobs.map((j) => h("i", { class: kind, title: `${j.package} (${j.stream}): ${s.jobName(j.kind, j.arch)}, ${j.started_at ? "started" : "waiting since"} ${s.hourOf(j.started_at ?? j.ready_at)}`, "data-package": j.package }));
document.addEventListener("click", (event) => { const name = event.target.dataset?.package; if (name) location.href = to({ package: name }); });

function overview(d) {
  const jobs = Object.values(d.jobs).map(([name, stream, kind, arch, ready_at, started_at]) => ({ package: name, stream, kind, arch, ready_at, started_at, platform: JOBS[kind].platform }));
  if (params.platform in LANES) return platformView(d, jobs.filter((j) => j.platform === params.platform));
  const running = jobs.filter((j) => j.started_at), waiting = jobs.filter((j) => !j.started_at && s.now() - j.ready_at >= 30000);
  const down = d.problems.some((p) => p.id === "macs");
  const macs = running.filter((j) => j.platform === "macos").length;
  const free = d.limits.jobs - running.length;
  return [
    h("section", {},
      h("h1", { tabindex: "-1" }, `${num(running.length)} of ${d.limits.jobs} machines are at work`, down ? ", but none of the 50 Macs" : waiting.length ? `, and ${plural(waiting.length, "job")} ${waiting.length === 1 ? "waits" : "wait"} for one` : ""),
      h("p", { class: "lead" }, d.counts.building ? [`They work on ${plural(d.counts.building, "package build")}`, d.counts.waiting ? [", the most that may run at a time. ", h("a", { href: to({ show: "waiting" }) }, `${plural(d.counts.waiting, "more build")} ${d.counts.waiting === 1 ? "waits" : "wait"} for a turn`), d.queue.empty_in ? `, which takes ${s.hours(d.queue)} at the present pace` : ""] : "", ". "] : "No package is being built right now. That is normal: a build starts when a package gets a new commit. ",
        `In the last 24 hours ${num(d.counts.passed)} builds passed and ${num(d.counts.failed)} failed.`)),
    h("section", { class: "intro" }, s.about("GitHub lends the machines: up to 500 at a time. A build is split into about ten jobs, and each job gets a machine of its own. This page shows every machine."), s.searchForm()),
    s.problemList(d.problems, { macs: [to({ platform: "macos" }), "See the waiting jobs"], download: [to({ cause: "download" }), "See these builds"], registry: [to({ show: "undelivered" }), "See these builds"] }),
    h("section", { class: "lanes live", "aria-labelledby": "lanes-h" }, h("h2", { id: "lanes-h" }, "Every machine, now"),
      Object.keys(LANES).map((p) => lane(p, d, running.filter((j) => j.platform === p), waiting.filter((j) => j.platform === p), down)),
      h("div", { class: "lane free" }, h("div", {}, h("h3", {}, "Free"), h("p", { class: "big" }, num(Math.max(0, free - (50 - macs)))), h("p", { class: "fine" }, "Machines that Linux and Windows can still take. They share the 450 that are not Macs.")),
        h("div", { class: "field", "aria-hidden": "true" }, squares(Math.max(0, free - (50 - macs)), "free")))),
    s.legend([
      [h("i", { class: "busy" }), "at work", "one machine running one job"],
      [h("i", { class: "busy slow" }), "slow", "it has run over twice as long as nine in ten jobs of its kind, and over 30 minutes"],
      [h("i", { class: "free" }), "free", "a machine nobody uses"],
      [h("i", { class: "waits" }), "waiting", "a job that is ready but has no machine yet"],
      ...(down ? [[h("i", { class: "gone" }), "not answering", "GitHub gives no machine, though we use fewer than we may"]] : [])], "What the squares mean"),
    h("section", { "aria-labelledby": "turn-h" }, h("h2", { id: "turn-h" }, "Builds that wait for their turn"),
      h("p", { class: "lead" }, s.outlook(d.queue, d.limits.builds)),
      d.next.length > 0 && h("div", {}, h("ol", { class: "next" }, d.next.map(([name, stream, at]) => h("li", {}, s.packageLink({ package: name }), " ", s.streamTag(stream), " ", h("span", { class: "fine" }, s.since(at))))),
        h("p", {}, h("a", { href: to({ show: "waiting" }) }, `See the whole line (${num(d.counts.waiting)})`)))),
    h("section", { "aria-labelledby": "day-h" }, h("h2", { id: "day-h" }, "The last 24 hours"),
      h("div", { class: "days" }, Object.keys(LANES).map((p, i) => day(p, d.history.map((x) => [x[1 + 2 * i], x[2 + 2 * i]]), d.history[0]?.[0]))),
      h("p", { class: "note" }, h("i", { class: "busy" }), " machines at work, ", h("i", { class: "waits" }), " jobs waiting, stacked on top. Read every 15 minutes; each chart has its own scale.")),
    h("section", { "aria-labelledby": "last-h" }, h("h2", { id: "last-h" }, "Finished in the last 24 hours"), tallies(d.counts), s.buildList(d.last, d.last.length)),
    s.legend(s.resultLegend("passed", "failed", "stopped", "undelivered"), "What the results mean"),
  ];
}

function lane(p, d, running, waiting, down) {
  const gone = p === "macos" && down;
  const slow = running.filter((j) => s.now() - j.started_at > s.slowAfter(d.usual[j.kind]));
  const oldest = waiting.length ? Math.min(...waiting.map((j) => j.ready_at)) : null;
  const waited = d.waited[p];
  return h("div", { class: `lane ${p}` },
    h("div", {}, h("h3", {}, h("a", { href: to({ platform: p }) }, LANES[p].name)),
      h("p", { class: "big" }, num(running.length), p === "macos" ? h("span", {}, ` of ${d.limits.macos}`) : null, h("span", {}, " at work")),
      h("p", { class: "fine" }, LANES[p].what)),
    h("div", { class: "field", "aria-hidden": "true" }, jobSquares(running.filter((j) => !slow.includes(j)), "busy"), jobSquares(slow, "busy slow"),
      p === "macos" ? squares(d.limits.macos - running.length, gone ? "gone" : "free") : null),
    h("div", { class: "line" },
      h("p", { class: "big" }, num(waiting.length), h("span", {}, waiting.length === 1 ? " job waits" : " jobs wait")),
      h("div", { class: "field", "aria-hidden": "true" }, jobSquares(waiting.slice(0, WAIT_SHOWN), "waits")),
      h("p", { class: "fine" }, oldest ? `The first in line has waited ${s.since(oldest)}. ` : "",
        gone ? "Nobody can say yet when they get one." : waited === null ? "No job started here in the last hour." : waited < MIN ? "In the last hour, nine in ten jobs got a machine at once." : `In the last hour, nine in ten jobs waited ${s.span(waited)} or less.`,
        slow.length ? ` ${plural(slow.length, "job is", "jobs are")} slow.` : "")));
}

/** Machines in use and jobs waiting, one column per quarter of an hour. The sentence says the same. */
function day(p, points, from) {
  const top = Math.max(p === "macos" ? 50 : 10, ...points.map(([a, b]) => a + b));
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  for (const [k, v] of Object.entries({ viewBox: `0 0 ${points.length} 40`, preserveAspectRatio: "none", "aria-hidden": "true" })) svg.setAttribute(k, v);
  const path = (cls, from, size) => {
    const el = document.createElementNS("http://www.w3.org/2000/svg", "path");
    el.setAttribute("class", cls);
    el.setAttribute("d", points.map((x, i) => (size(x) ? `M${i} ${(40 - (from(x) / top) * 40).toFixed(2)}h.8v-${((size(x) / top) * 40).toFixed(2)}h-.8z` : "")).join(""));
    svg.append(el);
  };
  path("at-work", () => 0, (x) => x[0]);
  path("in-line", (x) => x[0], (x) => x[1]);
  const most = Math.max(...points.map((x) => x[0])), line = Math.max(...points.map((x) => x[1]));
  const full = points.filter((x) => x[0] >= 48).length * 15 * MIN;
  return h("figure", {}, h("figcaption", {}, h("strong", {}, LANES[p].name), ` up to ${num(most)} at work, up to ${num(line)} waiting`, p === "macos" ? (full ? `; all Macs taken for ${s.span(full)}` : "; never all taken") : ""),
    h("div", { class: "chart" }, h("span", { class: "fine top" }, num(top)), svg), h("p", { class: "fine ends" }, h("span", {}, s.ago(from)), h("span", {}, "now")));
}

const tallies = (c) => h("ul", { class: "tallies" }, [["passed", c.passed], ["failed", c.failed], ["stopped", c.stopped], ["undelivered", c.undelivered]].map(([name, n]) =>
  h("li", {}, h("a", { href: to({ show: name }) }, s.mark(name), `${num(n)} ${s.RESULTS[name][0]}`))));

function platformView(d, jobs) {
  const p = params.platform;
  const only = params.only;
  const rows = jobs.filter((j) => (only === "waiting" ? !j.started_at : only === "running" ? j.started_at : true))
    .sort((a, b) => (a.started_at ? 1 : 0) - (b.started_at ? 1 : 0) || (a.started_at ?? a.ready_at) - (b.started_at ?? b.ready_at));
  const n = (test) => jobs.filter(test).length;
  const choice = (text, value) => h("li", {}, h("a", { href: to({ platform: p, only: value }), "aria-current": (only ?? "") === value ? "page" : null }, text));
  return [h("section", {}, back(), h("h1", { tabindex: "-1" }, `${LANES[p].name}: ${plural(n((j) => j.started_at), "job")} at work, ${num(n((j) => !j.started_at))} waiting`), h("p", { class: "lead" }, LANES[p].what),
    h("ul", { class: "tallies" }, choice(`All (${num(jobs.length)})`, ""), choice(`Waiting (${num(n((j) => !j.started_at))})`, "waiting"), choice(`At work (${num(n((j) => j.started_at))})`, "running"))),
    h("section", { class: "live" }, !rows.length ? h("p", { class: "empty" }, "None at the moment.") : s.table(h("table", { class: "list" }, h("caption", { class: "visually-hidden" }, "Jobs, those that have waited or run longest first"),
      h("thead", {}, h("tr", {}, ["Package", "Job", "State", "For"].map((t) => h("th", { scope: "col" }, t)))),
      h("tbody", {}, rows.map((j) => { const slow = j.started_at && s.now() - j.started_at > s.slowAfter(d.usual[j.kind]); return h("tr", {},
        h("th", { scope: "row" }, s.packageLink(j), " ", s.streamTag(j.stream)), h("td", {}, s.jobName(j.kind, j.arch)),
        h("td", { class: "result" }, h("i", { class: !j.started_at ? "waits" : slow ? "busy slow" : "busy" }), !j.started_at ? " waiting" : slow ? " at work, slow" : " at work"), h("td", {}, s.since(j.started_at ?? j.ready_at))); }))))) ];
}

const back = () => h("p", { class: "crumb" }, h("a", { href: to() }, "← All machines"));
const LISTS = { waiting: "Builds that wait for their turn", building: "Builds with jobs at work", passed: "Passed in the last 24 hours", failed: "Failed in the last 24 hours", stopped: "Stopped in the last 24 hours, not because of the package", undelivered: "Finished, but not delivered to the registry", finished: "Finished in the last 24 hours" };
const listView = (d) => [h("section", {}, back(), h("h1", { tabindex: "-1" }, params.cause in CAUSES ? `Builds with this error: ${CAUSES[params.cause].title.replace(/^./, (c) => c.toLowerCase())}` : LISTS[params.show] ?? LISTS.finished), h("p", { class: "lead" }, `${plural(d.list.total, "build")}.`)),
  h("section", { class: "live" }, s.buildList(d.list.rows, d.list.total, d.list.page)), s.legend(s.resultLegend("waiting", "running", "passed", "failed", "stopped"))];

function packageView(d) {
  const p = d.package;
  if (!p) return [back(), s.notFound(params.package), s.searchForm()];
  const at = p.streams.flatMap((x) => x.builds[0].jobs).filter((j) => j.ready_at && !j.finished_at);
  const works = at.filter((j) => j.started_at).length;
  return [h("section", {}, back(), h("h1", { tabindex: "-1" }, `${p.package} has ${works ? plural(works, "machine") : "no machine"} right now`, at.length > works ? `, and ${plural(at.length - works, "job")} waiting` : "")),
    ...p.streams.map((x) => { const b = x.builds[0]; return h("section", { class: "live" }, h("h2", {}, s.STREAM_NAMES[x.stream]),
      h("p", { class: "answer" }, h("strong", {}, s.mark(s.stateOf(b)), s.answer(b, p.usual_build, x.place))), s.commitLine(b),
      b.jobs.length ? s.jobTable(b.jobs, p.usual, "Its jobs and their machines") : null); }),
    s.jobLegend(), s.searchForm()];
}

s.start("Machines", view, (d) => ("package" in d ? packageView(d) : d.list ? listView(d) : overview(d)));
