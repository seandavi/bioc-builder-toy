// Design B: the page is an index of packages. Search first; every package and every list has an address.
import { CAUSES, PACKAGES, findPackages } from "../data.js";
import * as s from "../shared.js";
import { view } from "./view.js";
const { h, num, plural, to, params } = s;

let latest = new Map(); // package -> its entries on the front page, for the marks beside what a search finds

// ---- Search: the first part of every page ----

function search() {
  const form = s.searchForm();
  form.querySelector("datalist").remove();
  const input = form.querySelector("input");
  input.removeAttribute("list");
  input.setAttribute("aria-describedby", "found");
  const found = h("p", { id: "found", class: "fine", role: "status" }, "Type a part of its name.");
  const results = h("ul", { class: "names" });
  const look = () => {
    const { total, names } = findPackages(input.value);
    const typed = input.value.trim();
    found.textContent = !typed ? "Type a part of its name." : total ? `${plural(total, "package")}${total > names.length ? `, the first ${names.length} here` : ""}. Enter opens the one with exactly this name.` : "No package has that in its name.";
    results.replaceChildren(...(typed ? names : []).map((name) => h("li", {}, h("a", { href: to({ package: name }) }, name), latest.get(name)?.map((e) => [" ", h("span", { class: "result fine" }, s.mark(e.shape), e.word, ` (${e.stream})`)]))));
  };
  input.addEventListener("input", look);
  return h("section", { class: "search", "data-keep": "search" }, form, found, results);
}

// ---- The rail: every list, how long it is, and what its mark means ----

function rail(d) {
  const c = d.counts;
  const current = params.package ? null : params.cause ? "cause" : params.show ?? "";
  const row = (show, shape, name, n, meaning) => h("li", {}, h("a", { href: to({ show }), "aria-current": current === show ? "page" : null }, h("span", {}, shape && s.mark(shape), name), h("b", {}, num(n))), h("p", { class: "fine" }, meaning));
  const finished = (name) => row(name, name, s.RESULTS[name][0], c[name], s.RESULTS[name][1]);
  return h("nav", { class: "rail", "aria-label": "Lists of packages" },
    h("h2", {}, "Now"), h("ul", {}, row("building", "running", "Building", c.building, "at least one job has started"), row("waiting", "waiting", "Waiting", c.waiting, "for a free place"),
      row("macs", "queued", "Need a Mac", c.macs, `${d.macs.taken} of ${d.limits.macos} Macs are taken, ${plural(d.macs.waiting, "job")} ${d.macs.waiting === 1 ? "waits" : "wait"} for one. No other machines are so scarce`)),
    h("h2", {}, "Finished in the last 24 hours"), h("ul", {}, ["passed", "failed", "stopped", "undelivered"].map(finished)),
    h("h2", {}, "Any time"), h("ul", {}, row("all", null, "All packages", PACKAGES.length, "from A to Z")));
}

// ---- The index ----

const entries = (index) => Object.entries(index).map(([id, [name, stream, result, done, total, at, cause]]) => ({ id, package: name, stream, result, done, total, at, cause }));
const byName = (a, b) => a.package.localeCompare(b.package, "en", { sensitivity: "base" });
const indexOf = (list, note) => h("ul", { class: "index" }, list.map((e) => h("li", {}, s.mark(e.shape), h("span", { class: "who" }, h("span", { class: "visually-hidden" }, `${e.word}: `), s.packageLink(e), " ", s.streamTag(e.stream)), h("span", { class: "fine" }, note(e)))));

function front(d) {
  const shaped = (list, shape) => list.map((e) => ({ ...e, shape: shape ?? e.result, word: s.RESULTS[shape ?? e.result][0] }));
  const building = shaped(entries(d.building), "running").sort(byName);
  const waiting = shaped(entries(d.waiting), "waiting");
  const finished = shaped(entries(d.finished));
  latest = Map.groupBy([...building, ...waiting, ...finished], (e) => e.package);
  const trouble = building.filter((e) => e.cause);
  const slow = building.filter((e) => s.now() - e.at > 2 * d.usual_build[1]).sort((a, b) => a.at - b.at);
  return [
    h("section", { class: "live", "aria-labelledby": "now-h" }, h("h2", { id: "now-h" }, building.length ? `Building now: ${num(building.length)}` : "Nothing is being built right now"),
      building.length ? h("p", { class: "note" }, `From A to Z, with the jobs done of each. Half of all builds need less than ${s.span(d.usual_build[0])}, nine in ten less than ${s.span(d.usual_build[1])}.`, trouble.length ? ` In those with ! or ✕ something has already gone wrong.` : "", slow.length ? [" Much longer than usual: ", slow.slice(0, 5).map((e, i) => [i ? ", " : "", s.packageLink(e), ` (${s.since(e.at)})`]), slow.length > 5 ? ` and ${slow.length - 5} more` : "", "."] : "")
        : h("p", { class: "note" }, "That is normal. A build starts within minutes when a package gets a new commit."),
      indexOf(building.map((e) => (e.cause ? { ...e, shape: CAUSES[e.cause].own ? "failed" : "stopped", word: `building, ${CAUSES[e.cause].own ? "failed" : "stopped"} in one job` } : e)), (e) => `${e.done} of ${e.total}`)),
    d.counts.waiting > 0 && h("section", { class: "live", "aria-labelledby": "next-h" }, h("h2", { id: "next-h" }, `Next in line: ${num(d.counts.waiting)}`), h("p", { class: "lead" }, s.outlook(d.queue, d.limits.builds)),
      indexOf(waiting, (e) => s.since(e.at)), d.counts.waiting > waiting.length && h("p", {}, h("a", { href: to({ show: "waiting" }) }, "See the whole line"))),
    h("section", { class: "live", "aria-labelledby": "done-h" }, h("h2", { id: "done-h" }, "Finished last"), indexOf(finished, (e) => s.time(e.at, s.ago(e.at))), h("p", {}, h("a", { href: to({ show: "finished" }) }, "See all of the last 24 hours"))),
  ];
}

// ---- Lists ----

const TITLES = { building: "Building now", macs: "Waiting for a Mac", waiting: "Waiting for a free place, in this order", passed: "Passed in the last 24 hours", failed: "Failed in the last 24 hours", stopped: "Stopped in the last 24 hours, not because of the package", undelivered: "Finished, but not delivered to the registry", finished: "Finished in the last 24 hours" };
function listView(d) {
  const choice = (text, stream) => h("li", {}, h("a", { href: to({ show: params.show, cause: params.cause, stream }), "aria-current": (params.stream ?? "") === stream ? "page" : null }, text));
  return h("section", { class: "live" }, h("h1", { tabindex: "-1" }, params.cause in CAUSES ? `${CAUSES[params.cause].title}` : TITLES[params.show] ?? TITLES.finished),
    h("p", { class: "lead" }, `${plural(d.list.total, "build")}${params.stream ? ` of ${params.stream}` : ""}. `, params.cause in CAUSES ? (CAUSES[params.cause].own ? "The error is in the package." : "This is not the package's fault.") : ""),
    h("ul", { class: "choices", "aria-label": "Version of Bioconductor" }, choice("Both versions", ""), choice("devel, the next one", "devel"), choice("release, the current one", "release")),
    s.buildList(d.list.rows, d.list.total, d.list.page));
}
function allView() {
  const letters = [...new Set(PACKAGES.map((p) => p[0].toUpperCase()))].sort();
  const letter = letters.includes(params.letter) ? params.letter : "A";
  const names = PACKAGES.filter((p) => p[0].toUpperCase() === letter);
  return h("section", {}, h("h1", { tabindex: "-1" }, `Packages that start with ${letter}`), h("nav", { class: "letters", "aria-label": "First letter" }, letters.map((l) => h("a", { href: to({ show: "all", letter: l }), "aria-current": l === letter ? "page" : null }, l))),
    h("ul", { class: "names" }, names.map((name) => h("li", {}, h("a", { href: to({ package: name }) }, name)))));
}

// ---- One package ----

function packageView(d) {
  const p = d.package;
  if (!p) return [s.notFound(params.package)];
  // What moved last comes first.
  const streams = [...p.streams].sort((a, b) => b.builds[0].queued_at - a.builds[0].queued_at);
  return [h("section", {}, h("p", { class: "crumb" }, h("a", { href: to() }, "← All packages")), h("h1", { tabindex: "-1" }, p.package),
    h("ul", { class: "short" }, streams.map((x) => h("li", {}, s.streamTag(x.stream), " ", h("span", { class: "result" }, s.mark(s.stateOf(x.builds[0])), s.resultWord(x.builds[0])), x.builds[0].finished_at ? ` ${s.ago(x.builds[0].finished_at)}` : ` for ${s.since(x.builds[0].started_at ?? x.builds[0].queued_at)}`))),
    h("p", { class: "note" }, "This page has its own address. It always shows the newest build, so it can be kept or sent to someone.")),
    ...streams.map((x) => streamPart(p, x, d)), s.jobLegend()];
}
function streamPart(p, x, d) {
  const [b, ...before] = x.builds;
  const step = (name, at, otherwise) => h("div", {}, h("dt", {}, name), h("dd", {}, at ? s.time(at, `${s.hourOf(at)}, ${s.ago(at)}`) : otherwise));
  const macs = d.problems.some((q) => q.id === "macs") && b.jobs.some((j) => j.kind === "macos" && j.ready_at && !j.started_at);
  return h("section", { class: "live stream-part" }, h("h2", {}, s.STREAM_NAMES[x.stream], h("span", { class: "fine" }, ` (${x.version})`)),
    h("p", { class: "answer" }, h("strong", {}, s.mark(s.stateOf(b)), s.answer(b, p.usual_build, x.place))),
    macs && h("p", {}, s.mark("stopped"), "Its macOS jobs wait because GitHub gives no Macs at the moment. This is not the package's fault."),
    s.commitLine(b),
    h("dl", { class: "steps" }, step("Commit seen", b.queued_at), step("Build started", b.started_at, "waits for its turn"), step("Build finished", b.finished_at, b.started_at ? "still building" : "not yet"), step("Result delivered", b.delivered_at, s.late(b) ? "the registry does not answer" : "not yet")),
    b.jobs.length ? s.jobTable(b.jobs, p.usual, "Jobs and logs") : h("p", { class: "note" }, "Job details are kept for builds of the last 24 hours in this mockup."),
    h("details", {}, h("summary", {}, `Earlier builds (${before.length})`), h("ul", { class: "before" }, before.map((o) => h("li", {}, h("span", { class: "result" }, s.mark(s.stateOf(o)), s.resultWord(o)), " ", s.time(o.finished_at, s.ago(o.finished_at)), " ", s.outside("the commit on code.bioconductor.org", `Commit ${o.sha}`, o.sha), " ", h("q", {}, o.subject))))));
}

s.start("Packages", view, (d) => {
  const start = !("package" in d) && !d.list && params.show !== "all";
  const c = d.counts;
  return [
    start && h("section", { class: "hello" }, h("h1", { tabindex: "-1" }, "Has your package been built?"),
      s.about("Look up a package to see whether its newest commit was seen, whether it is being built, how it went, and where the logs are.")),
    search(),
    start && h("p", { class: "lead pulse" }, `Right now ${plural(c.building, "package build")} ${c.building === 1 ? "is" : "are"} under way and ${c.waiting ? num(c.waiting) : "none"} ${c.waiting === 1 ? "waits" : "wait"}${d.queue.empty_in ? `, which takes ${s.hours(d.queue)} at the present pace` : ""}. In the last 24 hours ${num(c.passed)} passed, ${num(c.failed)} failed, and ${num(c.stopped)} stopped for a reason outside the package.`),
    !("package" in d) && (start || d.problems.length > 0) && (s.problemList(d.problems, { macs: [to({ show: "macs" }), "See the builds that wait"], download: [to({ cause: "download" }), "See these builds"], registry: [to({ show: "undelivered" }), "See these builds"] }) || h("div", {})),
    ...("package" in d ? packageView(d) : [h("div", { class: "with-rail" }, rail(d), h("div", {}, d.list ? listView(d) : params.show === "all" ? allView() : front(d)))]),
  ];
});
