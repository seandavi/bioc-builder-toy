// Design D: design B (packages, search first) after its review, with a table of the machines from design A and the
// list of what is held up from design C. The first thing on the page is whether something is wrong.
import { CAUSES, JOBS, PACKAGES, findPackages } from "../data.js";
import * as s from "../shared.js";
import { view, heldBy, downPlatform } from "./view.js";
const { h, num, plural, to, params } = s;

const PLATFORM_NAMES = { macos: "macOS", windows: "Windows", linux: "Linux" };
/** "One build waits", "2 builds wait": a number is never without its unit, because builds and jobs both wait. */
const wait = (n, one, rest) => `${n ? plural(n, one) : `no ${one}`} ${n > 1 ? "wait" : "waits"} ${rest}`;
const capital = (text) => text.replace(/^./, (c) => c.toUpperCase());
const atTime = () => (s.isLive() ? "" : `${capital(s.nowWord())}: `);

// ---- On every page: the search, and what these builds are ----

function search() {
  const form = s.searchForm();
  form.querySelector("datalist").remove();
  const input = form.querySelector("input");
  input.removeAttribute("list");
  input.setAttribute("aria-describedby", "found");
  const found = h("p", { id: "found", class: "fine", role: "status" }, "Type a part of its name.");
  const results = h("ul", { class: "names" });
  input.addEventListener("input", () => {
    const { total, names } = findPackages(input.value);
    const typed = input.value.trim();
    found.textContent = !typed ? "Type a part of its name." : total ? `${plural(total, "package")}${total > names.length ? `, the first ${names.length} here` : ""}. Enter opens the one with exactly this name.` : "No package has that in its name.";
    results.replaceChildren(...(typed ? names : []).map((name) => h("li", {}, h("a", { href: to({ package: name }) }, name))));
  });
  return h("section", { class: "search", "data-keep": "search" }, form, found, results);
}

const trial = () => h("p", { class: "trial" }, h("strong", {}, "These builds are a trial and only give reports."), " They are not what ", h("code", {}, "BiocManager::install()"), " installs: that still comes from Bioconductor's own builds. ", h("a", { href: to() }, "What is this?"));

// ---- The front page: is it healthy? ----

/** What each problem of the scheduler's list means, in a line or two: whose it is, what goes on, who has to act. */
const PROBLEMS = {
  macs: (n) => ["GitHub, which lends the machines.", `${wait(n, "macOS job", "until Macs are back")}. Linux and Windows go on.`, to({ show: "macs" }), "See the builds that wait"],
  download: () => ["A cause they share, not the packages.", "Their Windows jobs cannot download what they need. The team that runs this system has to repeat them; package developers need not do anything.", to({ cause: "download" }), "See these builds"],
  registry: (n) => ["The registry, which stores the results.", `${wait(n, "finished build", "to be delivered")}. ${n === 1 ? "Its result is" : "Their results are"} known and shown here.`, to({ show: "undelivered" }), "See these builds"],
};

function health(d) {
  const c = d.counts;
  const builds = `${plural(c.building, "build")} ${s.isLive() ? (c.building === 1 ? "is" : "are") : c.building === 1 ? "was" : "were"} under way`;
  return h("section", { class: "health" },
    h("h1", { tabindex: "-1" }, atTime(), d.problems.length ? `${plural(d.problems.length, "problem")} that no package caused` : c.building || c.waiting ? `${builds}${c.waiting ? `, ${num(c.waiting)} ${s.isLive() ? (c.waiting === 1 ? "waits" : "wait") : "waited"} to start` : ""}` : "Nothing is being built"),
    d.problems.length > 0 && h("ol", { class: "problems", "aria-label": "Problems" }, d.problems.map((p) => { const [whose, text, href, link] = PROBLEMS[p.id](p.count); return h("li", { "data-key": p.id }, h("h2", {}, s.mark("stopped"), s.problemText(p).title), h("p", {}, "Whose: ", h("strong", {}, whose), " ", text, " ", h("a", { href }, link))); })),
    !d.problems.length && facts(d));
}
/** The rest of the summary. With problems it comes after the search, which would otherwise be off a phone's first screen. */
function facts(d) {
  const c = d.counts;
  const jobsWait = Object.values(d.jobs).reduce((n, [, waiting]) => n + waiting, 0);
  return h("ul", { class: "facts" },
    !c.building && !c.waiting && h("li", { "data-key": "idle" }, "That is normal: a build starts within minutes when a package gets a new commit."),
    !d.problems.length && h("li", { "data-key": "ok" }, s.mark("passed"), "No known problem with GitHub's machines, the registry or this system."),
    jobsWait > 0 && h("li", { "data-key": "jobs" }, `${plural(jobsWait, "job")} of the builds under way ${jobsWait === 1 ? "waits" : "wait"} for a machine.`),
    c.held > 0 && h("li", { "data-key": "held" }, s.mark("held"), h("a", { href: "#held" }, `${plural(c.held, "build")} ${c.held === 1 ? "is" : "are"} held up`), "."),
    h("li", { "data-key": "feed" }, `New commits were last looked for ${s.ago(d.feedAt)}. In the last 24 hours ${num(c.passed)} builds passed and ${num(c.failed)} failed.`));
}

// ---- Builds and machines, one line each ----

/** Two rows of columns, one per quarter of an hour: above the line what ran, below it what waited. Each half has its own scale. */
function chart([ran, waited]) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  for (const [k, v] of Object.entries({ viewBox: `0 0 ${ran.length} 30`, preserveAspectRatio: "none", "aria-hidden": "true" })) svg.setAttribute(k, v);
  const half = (cls, values, size, y) => {
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path"), most = Math.max(1, ...values);
    path.setAttribute("class", cls);
    path.setAttribute("d", values.map((n, i) => (n ? `M${i} ${y}h1v${((n / most) * size).toFixed(1)}h-1z` : "")).join(""));
    svg.append(path);
  };
  half("ran", ran, -18, 19);
  half("waited", waited, 10, 20);
  return h("div", { class: "chart" }, svg, h("span", { class: "fine" }, `most: ${num(Math.max(0, ...ran))} running, ${num(Math.max(0, ...waited))} waiting`));
}

function machines(d) {
  const c = d.counts, macsDown = downPlatform(d.problems) === "macos";
  const all = Object.values(d.jobs), sum = (i) => all.reduce((n, x) => n + x[i], 0);
  // In a quiet hour the platforms would be three rows of nothing.
  const quiet = sum(0) <= d.limits.jobs / 10 && !sum(1) && !d.problems.length;
  const names = Object.keys(PLATFORM_NAMES), added = (i) => d.history.macos[i].map((_, at) => names.reduce((n, p) => n + d.history[p][i][at], 0));
  const row = (key, name, what, running, limit, waitingNow, waiting, since, history) => h("tr", { class: key, "data-key": key }, h("th", { scope: "row" }, name, what && h("span", { class: "fine" }, what)),
    h("td", {}, h("b", {}, num(running)), limit ? ` of ${num(limit)}` : "", h("span", { class: "unit" }, " running")), h("td", {}, waiting, since ? h("span", { class: "fine" }, `the first for ${s.since(since)}`) : null), h("td", {}, chart([[...history[0], running], [...history[1], waitingNow]])));
  const platform = (p) => { const [running, waiting, since] = d.jobs[p]; return row(p, PLATFORM_NAMES[p], null, running, p === "macos" ? d.limits.macos : null, waiting, [p === "macos" && macsDown ? s.mark("stopped") : null, waiting ? wait(waiting, "job", p === "macos" ? "for a Mac" : "for a machine") : "no job waits"], since, d.history[p]); };
  const macsFull = d.jobs.macos[0] >= d.limits.macos, idle = d.limits.jobs - sum(0);
  return h("section", { class: "machines", "aria-labelledby": "machines-h" }, h("h2", { id: "machines-h" }, `Builds and machines ${s.nowWord()}`),
    s.table(h("table", {}, h("thead", {}, h("tr", {}, ["", "Running", "Waiting", "Last 24 hours"].map((t) => (t ? h("th", { scope: "col" }, t) : h("td", {}))))),
      h("tbody", {}, row("builds", "Builds", "of one package in one version", c.building, d.limits.builds, c.waiting, wait(c.waiting, "build", "to start"), d.queue.oldest_at, d.history.builds),
        row("jobs", "Jobs", "about 10 per build, each on its own machine", sum(0), d.limits.jobs, sum(1), sum(1) ? wait(sum(1), "job", "for a machine") : "no job waits", null, [added(0), added(1)]),
        quiet ? null : names.map(platform)))),
    h("p", { class: "note" }, quiet ? "" : `GitHub lends the machines, and at most ${d.limits.macos} Macs. Only builds for release need one. `,
      macsFull ? `All Macs are taken, so macOS jobs wait although ${num(idle)} other machines are free. ` : "",
      d.mac_wait && !macsDown ? `In the last hour nine in ten macOS jobs waited ${s.span(d.mac_wait)} or less. ` : "",
      c.waiting && idle > 50 ? `Builds wait although ${num(idle)} machines are free, because at most ${num(d.limits.builds)} builds may run at a time. ` : "",
      "The charts show the last 24 hours: above the line what ran, below it what waited."));
}

// ---- The queue: how much comes in, how much leaves, how long that takes ----

function queue(d) {
  const q = d.queue;
  if (!q.waiting) return null;
  const figure = (name, value, note) => h("div", {}, h("dt", {}, name), h("dd", {}, h("b", {}, value), h("span", { class: "fine" }, note)));
  return h("section", { "aria-labelledby": "queue-h" }, h("h2", { id: "queue-h" }, `Queue: ${wait(q.waiting, "build", "to start")}`),
    h("dl", { class: "pace" }, figure("Came in", num(q.arrived_last_hour), "builds in the last hour"), figure("Started", num(q.started_last_hour), "builds in the last hour"),
      figure("Whole queue empty in", q.empty_in ? s.hours(q) : "not known yet", q.empty_in ? "at the pace of the last three hours, if nothing new comes in" : "the queue is too young to know its pace")),
    h("p", { class: "note" }, q.arrived_last_hour > q.started_last_hour ? "More came in than started, so the queue is growing. " : "", "All this is about the whole queue. The page of a package has its own place in it."),
    h("h3", {}, "Next to start"), index(entries(d.waiting).sort((a, b) => a.at - b.at), "waiting", (e) => `has waited ${s.since(e.at)}`), seeAll("waiting", d.counts.waiting, "waiting builds"));
}

// ---- What is held up, longest first ----

const heldRows = (held) => Object.entries(held).map(([id, [name, stream, kind, arch, from, runs, usual, most]]) => ({ id, package: name, stream, kind, arch, from, runs, usual, most })).sort((a, b) => a.from - b.from);
function heldText(x, down) {
  const job = s.jobName(x.kind, x.arch).replace("Build and check on ", ""), time = s.since(x.from);
  if (x.runs) return `${job}: running for ${time}, usually ${s.span(x.usual)}, nine in ten under ${s.span(x.most)}`;
  return `${job}: waiting for a machine for ${time}${JOBS[x.kind].platform === down ? ", GitHub gives none" : ""}${x.usual ? `; then usually runs ${s.span(x.usual)}` : ""}`;
}
const heldList = (d) => h("ol", { class: "held" }, heldRows(d.held).map((x) => h("li", { "data-key": x.id }, s.mark("held"), h("div", {}, s.packageLink(x), " ", s.streamTag(x.stream), h("p", { class: "fine" }, heldText(x, downPlatform(d.problems)))))));
const HELD_NOTE = "Longest first. Named here: builds with a job that has run over twice as long as nine in ten of its kind, and over 30 minutes; that has waited over an hour for a machine; or that needs a platform without any machines.";
const held = (d) => d.counts.held > 0 && h("section", { id: "held", "aria-labelledby": "held-h" }, h("h2", { id: "held-h", tabindex: "-1" }, `Held up: ${plural(d.counts.held, "build")}`), heldList(d), seeAll("held", d.counts.held, "held-up builds", Object.keys(d.held).length));

// ---- Previews ----

const entries = (list) => Object.entries(list).map(([id, [name, stream, result, done, total, at, cause, kinds]]) => ({ id, package: name, stream, result, done, total, at, cause, kinds }));
const index = (list, shape, note) => h("ul", { class: "index" }, list.map((e) => { const [mark, word] = shape === null ? [e.result, s.RESULTS[e.result][0]] : e.cause ? [CAUSES[e.cause].own ? "failed" : "stopped", `building, ${CAUSES[e.cause].own ? "failed" : "stopped"} in one job`] : [shape, s.RESULTS[shape][0]];
  return h("li", { "data-key": e.id }, s.mark(mark), h("div", {}, h("span", { class: "visually-hidden" }, `${word}: `), s.packageLink(e), " ", s.streamTag(e.stream), " ", h("span", { class: "fine" }, note(e, word)))); }));
const seeAll = (show, n, what, here = 0) => n > here && h("p", { class: "all" }, h("a", { href: to({ show }) }, `See all ${num(n)} ${what}`));

const DOING = { prepare: "starting", source: "source package", linux: "Linux", windows: "Windows", macos: "macOS", advice: "style advice", container: "container images", report: "report", deliver: "delivery" };
function previews(d) {
  const building = entries(d.building).sort((a, b) => b.at - a.at), finished = entries(d.finished).sort((a, b) => b.at - a.at);
  const c = d.counts;
  return h("div", { class: "previews" },
    h("section", { "aria-labelledby": "now-h" }, h("h2", { id: "now-h" }, building.length ? `Building ${s.nowWord()}: ${plural(c.building, "build")}` : `Building ${s.nowWord()}: none`),
      building.length ? [c.building > building.length && h("p", { class: "note" }, "The newest of them:"), index(building, "running", (e) => `${e.done} of ${e.total} jobs done${s.isLive() ? ", now: " : "; "}${e.kinds.map((k) => DOING[k]).join(", ") || "waiting for a machine"}`), seeAll("building", c.building, "builds under way", building.length)]
        : h("p", { class: "empty" }, "The next build starts when a package gets a new commit.")),
    h("section", { "aria-labelledby": "done-h" }, h("h2", { id: "done-h" }, "Finished last"), index(finished, null, (e, word) => [word, ", ", s.time(e.at, s.ago(e.at))]), seeAll("finished", c.passed + c.failed + c.stopped, "of the last 24 hours")));
}

// ---- Every list, how long it is, and what its mark means: the legend, too ----

function lists(d) {
  const c = d.counts;
  const current = params.package ? null : params.show ?? null;
  const row = (show, shape, name, n, meaning) => h("li", { class: n ? null : "none" }, h("a", { href: to({ show }), "aria-current": current === show ? "page" : null }, h("span", {}, shape && s.mark(shape), name), h("b", {}, num(n))), h("p", { class: "fine" }, meaning));
  const finished = (name) => row(name, name, capital(s.RESULTS[name][0]), c[name], s.RESULTS[name][1]);
  return h("nav", { class: "rail", "aria-label": "Lists of builds" },
    h("h2", {}, `Builds ${s.nowWord()}`), h("ul", {}, row("building", "running", "Building", c.building, "at least one job has started"), row("waiting", "waiting", "Waiting to start", c.waiting, "all places for builds are taken"),
      row("macs", "queued", "Need a Mac", c.macs, "building, and a macOS job waits for a machine"), row("held", "held", "Held up", c.held, "building, and a job runs or waits much too long")),
    h("h2", {}, "Finished in the last 24 hours"), h("ul", {}, ["passed", "failed", "stopped", "undelivered"].map(finished)),
    h("h2", {}, "Any time"), h("ul", {}, row("all", null, "All packages", PACKAGES.length, "from A to Z"),
      h("li", {}, s.outside("the check results of every package", "Check results of every package", "Check results"), h("p", { class: "fine" }, "what R CMD check said, for every package and platform"))));
}

// ---- Lists ----

const TITLES = { building: "Building", macs: "Builds that need a Mac and wait for one", waiting: "Builds that wait to start, in this order", held: "Held up", passed: "Passed in the last 24 hours", failed: "Failed in the last 24 hours", stopped: "Stopped in the last 24 hours, not because of the package", undelivered: "Finished, but not delivered to the registry", finished: "Finished in the last 24 hours" };
const problemsElsewhere = (d) => d.problems.length > 0 && h("p", { class: "elsewhere" }, s.mark("stopped"), h("a", { href: to() }, `${plural(d.problems.length, "problem")} that no package caused`), ` ${d.problems.length === 1 ? "slows" : "slow"} builds ${s.isLive() ? "at the moment" : s.nowWord()}.`);
const heading = (text) => h("h1", { tabindex: "-1" }, text, s.isLive() ? "" : `, ${s.nowWord()}`);
const home = () => h("p", { class: "crumb" }, h("a", { href: to() }, "← Start page"));

function heldView(d) {
  return h("section", {}, home(), heading(`${TITLES.held}: ${plural(d.counts.held, "build")}`), h("p", { class: "note" }, HELD_NOTE), d.counts.held ? heldList(d) : h("p", { class: "empty" }, "None at the moment."));
}
function listView(d) {
  const choice = (text, stream) => h("li", {}, h("a", { href: to({ show: params.show, cause: params.cause, stream }), "aria-current": (params.stream ?? "") === stream ? "page" : null }, text));
  const known = params.cause in CAUSES;
  return h("section", {}, home(), heading(known ? CAUSES[params.cause].title : TITLES[params.show] ?? TITLES.finished),
    h("p", { class: "lead" }, `${plural(d.list.total, "build")}${params.stream ? ` of ${params.stream}` : ""}. `, known ? (CAUSES[params.cause].own ? "The error is in the package." : "This is not the package's fault.") : ""),
    h("ul", { class: "choices", "aria-label": "Version of Bioconductor" }, choice("Both versions", ""), choice("devel, the next one", "devel"), choice("release, the current one", "release")),
    s.buildList(d.list.rows, d.list.total, d.list.page));
}
function allView() {
  const letters = [...new Set(PACKAGES.map((p) => p[0].toUpperCase()))].sort();
  const letter = letters.includes(params.letter) ? params.letter : "A";
  const names = PACKAGES.filter((p) => p[0].toUpperCase() === letter);
  return h("section", {}, home(), h("h1", { tabindex: "-1" }, `Packages that start with ${letter}`), h("nav", { class: "letters", "aria-label": "First letter" }, letters.map((l) => h("a", { href: to({ show: "all", letter: l }), "aria-current": l === letter ? "page" : null }, l))),
    h("ul", { class: "names" }, names.map((name) => h("li", {}, h("a", { href: to({ package: name }) }, name)))));
}

// ---- One package ----

function packageView(d) {
  const p = d.package;
  if (!p) return [s.notFound(params.package)];
  // What moved last comes first.
  const streams = [...p.streams].sort((a, b) => b.builds[0].queued_at - a.builds[0].queued_at);
  return [h("section", { class: "top" }, home(), h("h1", { tabindex: "-1" }, p.package),
    h("ul", { class: "short" }, streams.map((x) => { const b = x.builds[0]; return h("li", { "data-key": x.stream }, s.streamTag(x.stream), " ", h("span", { class: "result" }, s.mark(s.stateOf(b)), b.started_at ? s.resultWord(b) : "waiting to start"), b.finished_at ? ` ${s.ago(b.finished_at)}` : ` for ${s.since(b.started_at ?? b.queued_at)}`); })),
    h("p", { class: "note" }, "The newest build of each version. The address of this page can be kept or sent to someone.")),
    ...streams.map((x) => streamPart(p, x, d)), s.jobLegend()];
}

/** The place of one build, apart from the length of the whole queue. */
function place(x, q) {
  const b = x.builds[0];
  if (b.started_at || !x.place) return null;
  const turn = q.empty_in && { empty_in: q.empty_in.map((ms) => (ms * x.place) / q.waiting) };
  return h("p", { class: "place" }, h("strong", {}, `Place ${num(x.place)} of ${num(q.waiting)} in the queue.`), turn ? ` At the pace of the last three hours its turn comes in ${s.hours(turn)}. Builds that the team repeats by hand go first and can delay it.` : " The queue is too young to say when its turn comes.");
}

function streamPart(p, x, d) {
  const [b, ...before] = x.builds;
  const step = (name, at, otherwise) => h("div", {}, h("dt", {}, name), h("dd", {}, at ? s.time(at, s.isLive() ? `${s.hourOf(at)}, ${s.ago(at)}` : s.ago(at).replace(/^(at|on) /, "")) : otherwise));
  const is = (id) => d.problems.some((q) => q.id === id);
  const down = downPlatform(d.problems), by = b.started_at && !b.finished_at ? heldBy(b.jobs, p.usual, s.now(), down) : null;
  const incident = by && !by.runs && JOBS[by.kind].platform === down;
  const checks = `the check results of ${p.package} (${x.stream === "devel" ? "devel" : x.branch}/package/${p.package})`;
  return h("section", { class: "stream-part", "data-key": x.stream }, h("h2", {}, s.STREAM_NAMES[x.stream], h("span", { class: "fine" }, ` (${x.version})`)),
    h("p", { class: "answer" }, h("strong", {}, s.mark(s.stateOf(b)), b.started_at ? s.answer(b, p.usual_build, x.place) : "Seen, and waiting to start.")),
    place(x, d.queue),
    by && h("p", { class: "by" }, s.mark("held"), h("strong", {}, "Held up. "), heldText({ ...by, usual: p.usual[by.kind][0], most: p.usual[by.kind][1] }, down), ".", incident ? " That is GitHub's problem, not the package's." : ""),
    b.jobs.some((j) => j.cause === "download") && is("download") && h("p", { class: "by" }, s.mark("stopped"), "Many builds have the same error now, so it is not this package. ", h("a", { href: PROBLEMS.download()[2] }, "See them all")),
    s.late(b) && is("registry") && h("p", { class: "by" }, s.mark("undelivered"), "The registry does not answer at the moment. The result is safe and will be delivered."),
    s.commitLine(b),
    h("dl", { class: "steps" }, step("Commit seen", b.queued_at), step("Build started", b.started_at, "waits for its turn"), step("Build finished", b.finished_at, b.started_at ? "still building" : "not yet"), step("Result delivered", b.delivered_at, s.late(b) ? "the registry does not answer" : "not yet")),
    h("p", { class: "checks" }, s.outside(checks, `Check results for ${x.stream}: ${p.package}`, `Check results for ${x.stream}`), b.delivered_at ? ", by platform, with the output of R CMD check. They are renewed about once an hour." : ", by platform. Until this build is delivered, they are those of the build before it."),
    !b.started_at ? h("p", { class: "note" }, `Its ${num(b.total)} jobs, each with a log, are listed here when it starts.`) : b.jobs.length ? s.jobTable(b.jobs, p.usual, "Jobs and logs") : h("p", { class: "note" }, "Job details are kept for builds of the last 24 hours in this mockup."),
    h("details", {}, h("summary", {}, `Earlier builds (${before.length})`), h("ul", { class: "before" }, before.map((o) => h("li", { "data-key": o.id }, h("span", { class: "result" }, s.mark(s.stateOf(o)), s.resultWord(o)), " ", s.time(o.finished_at, s.ago(o.finished_at)), " ", s.outside("the commit on code.bioconductor.org", `Commit ${o.sha}`, o.sha), " ", h("q", {}, o.subject))))));
}

s.start("Bioconductor trial builds", view, (d) => {
  if ("package" in d) return [search(), trial(), problemsElsewhere(d), ...packageView(d)];
  if (d.list || params.show) return [search(), trial(), problemsElsewhere(d), h("div", { class: "with-rail" }, d.list ? listView(d) : params.show === "held" ? heldView(d) : allView(), lists(d))];
  return [
    health(d),
    h("div", { class: "hello" }, search(), s.about("")),
    d.problems.length > 0 && facts(d),
    h("div", { class: "with-rail" }, h("div", {}, machines(d), held(d), queue(d), previews(d)), lists(d)),
  ];
});
