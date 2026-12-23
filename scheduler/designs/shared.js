// What the three designs have in common, so that they differ in their idea only: words, marks, times,
// lists, the search field, the connection. All text goes in through textContent, never as HTML.

import { createWorld, findPackages, JOBS, CAUSES, PACKAGES, STATES, LATE, MIN, HOUR, DAY } from "./data.js";

export const $ = (id) => document.getElementById(id);
const number = new Intl.NumberFormat("en-US");
export const num = (n) => number.format(n);
export const plural = (n, one, many = `${one}s`) => `${num(n)} ${n === 1 ? one : many}`;

/** h("a", {href, class}, ...children): an element. Strings become text; null and false are left out. */
export function h(tag, attributes, ...children) {
  const el = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes ?? {})) if (value !== null && value !== undefined && value !== false) el.setAttribute(name, value === true ? "" : value);
  el.append(...children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}

// ---- Marks: each has its own shape, so that color is never the only difference ----

const SHAPES = {
  waiting: "M8 6.6a1.4 1.4 0 1 0 0 2.8 1.4 1.4 0 0 0 0-2.8z",
  queued: "M8 2.8a5.2 5.2 0 1 0 0 10.4A5.2 5.2 0 0 0 8 2.8z",
  running: "M4.5 2.8v10.4L13 8z",
  passed: "M2.8 8.6l3.4 3.4 7-8",
  failed: "M3.6 3.6l8.8 8.8M12.4 3.6l-8.8 8.8",
  advice: "M8 2.8v.7M8 7v6.2",
  stopped: "M8 2.5v6.5M8 12.2v1.3",
  undelivered: "M2.5 13.5h11M8 10V2.5M4.8 5.4L8 2.2l3.2 3.2",
};
export function mark(name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  for (const [k, v] of Object.entries({ viewBox: "0 0 16 16", "aria-hidden": "true", class: `mark s-${name}` })) svg.setAttribute(k, v);
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", SHAPES[name]);
  svg.append(path);
  return svg;
}

/** What a build's mark is called, and what it means. */
export const RESULTS = {
  waiting: ["waiting", "it has not started: all places for builds are taken"],
  running: ["building", "at least one of its jobs has started"],
  passed: ["passed", "it was built and checked without an error on every platform"],
  failed: ["failed", "an error in the package itself, for its developers to look at"],
  stopped: ["stopped", "a machine or a download failed, not the package. Its developers need not do anything"],
  undelivered: ["not delivered", "finished, but the registry has not confirmed that it has the result"],
};
export const stateOf = (b) => b.result ?? (b.started_at ? "running" : "waiting");
export const resultWord = (b) => RESULTS[stateOf(b)][0];
export const why = (b) => (b.cause ? CAUSES[b.cause].title : null);

export const ARCH = { x86_64: "Intel", arm64: "ARM" };
export const jobName = (kind, arch) => JOBS[kind].what + (["linux", "windows", "macos", "container"].includes(kind) ? `, ${ARCH[arch]}` : "");

export function legend(entries, title = "What the marks mean") {
  return h("section", { class: "legend", "aria-label": title }, h("h2", {}, title),
    h("dl", {}, entries.map(([shape, name, meaning]) => h("div", {}, h("dt", {}, shape, name), h("dd", {}, meaning)))));
}
export const resultLegend = (...names) => names.map((name) => [mark(name), ...RESULTS[name]]);

// ---- Times ----

let clock = Date.now(); // the time of the data shown, not of this computer
export const now = () => clock;
export function span(ms) {
  const min = Math.floor(ms / MIN);
  if (min < 1) return "under 1 min";
  if (min < 90) return `${min} min`;
  if (ms < 10 * HOUR) return `${Math.floor(min / 60)} h ${min % 60 ? `${min % 60} min` : ""}`.trim();
  return ms < 2 * DAY ? `${Math.round(ms / HOUR)} h` : `${Math.round(ms / DAY)} days`;
}
export const since = (at) => span(clock - at);
export const ago = (at) => (clock - at < MIN ? "just now" : clock - at < 3 * HOUR || clock - at > 2 * DAY ? `${since(at)} ago` : `${Math.round((clock - at) / HOUR)} h ago`);
export const hourOf = (at) => new Date(at).toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
export const time = (at, text) => h("time", { datetime: new Date(at).toISOString(), title: new Date(at).toLocaleString("en-US") }, text);
/** Much longer than usual: over twice what nine in ten jobs of the kind need, and at least 30 minutes. */
export const slowAfter = (usual) => Math.max(30 * MIN, 2 * (usual?.[1] ?? 0));

// ---- Addresses: everything the page shows is in the query, so each view can be sent to someone ----

export const params = Object.fromEntries(typeof location === "undefined" ? [] : new URLSearchParams(location.search));
params.state = STATES.includes(params.state) ? params.state : "busy";
/** The address of a view of this design. The mockup's own switches (state, builds, link) stay. */
export function to(view = {}) {
  const query = new URLSearchParams();
  for (const [k, v] of Object.entries({ state: params.state, builds: params.builds, link: params.link, ...view })) if (v !== undefined && v !== null && v !== "") query.set(k, v);
  return `?${query}`;
}
export const packageLink = (b) => h("a", { class: "package", href: to({ package: b.package }) }, b.package);
export const streamTag = (stream) => h("span", { class: `stream ${stream}` }, stream);
/** The real page links to GitHub and to code.bioconductor.org; invented jobs have nothing there. */
export const outside = (what, label, text) => h("a", { href: `../outside.html?to=${encodeURIComponent(what)}`, "aria-label": label }, text);

// ---- Pieces of a page ----

export function searchForm() {
  const input = h("input", { id: "q", name: "package", type: "search", list: "names", autocomplete: "off", autocapitalize: "off", spellcheck: "false", value: params.package ?? "", required: true });
  const names = h("datalist", { id: "names" });
  // 2,700 options are only made when someone is about to type.
  input.addEventListener("focus", () => { if (!names.children.length) names.append(...PACKAGES.map((name) => h("option", { value: name }))); });
  return h("form", { class: "find", role: "search" }, h("label", { for: "q" }, "Find a package"), h("span", { class: "field" }, input, h("button", {}, "Show")), names,
    Object.entries({ state: params.state, builds: params.builds, link: params.link }).filter(([, v]) => v).map(([name, value]) => h("input", { type: "hidden", name, value })));
}

export const about = (idea) => h("div", { class: "about" },
  h("p", {}, "Bioconductor is a collection of about 2,500 packages for the R language. When the code of one changes, this system builds it and checks it on Linux, Windows and macOS. Most packages have two versions: ", streamTag("release"), ", the current one, and ", streamTag("devel"), ", the next. ", idea),
  h("p", {}, h("strong", {}, "These builds are a trial and only give reports."), " They are not what ", h("code", {}, "BiocManager::install()"), " installs: that still comes from Bioconductor's own builds."));

/** The words for each problem of the scheduler's list: whose it is, what it means, what to do. */
function problemText(p) {
  const minutes = since(p.since);
  if (p.id === "macs") return { title: `No Mac has started a job for ${minutes}`, whose: "GitHub, which lends the machines", text: `${plural(p.count, "macOS job")} ${p.count === 1 ? "waits" : "wait"}. Linux and Windows go on. Builds with a macOS job cannot finish until Macs are back; then they go on by themselves.` };
  if (p.id === "download") return { title: `${plural(p.count, "build")} hit the same error in ${minutes}`, whose: "Something they share, not the packages", text: "Their Windows jobs could not download the packages they depend on. The team that runs this system has to repeat them; package developers need not do anything." };
  return { title: `The registry has not answered for ${minutes}`, whose: "The registry, where finished builds are stored", text: `${plural(p.count, "finished build")} ${p.count === 1 ? "waits" : "wait"} to be delivered. Their results are known and shown here.` };
}
/** links: problem id -> the address in this design where its builds or jobs are listed, and the text of the link. */
export const problemList = (problems, links) => problems.length > 0 && h("section", { class: "problems", "aria-labelledby": "problems-h" },
  h("h2", { id: "problems-h" }, `${plural(problems.length, "problem")} that no package caused`),
  h("ol", {}, problems.map((p) => { const t = problemText(p); return h("li", {}, h("h3", {}, mark("stopped"), t.title), h("p", { class: "whose" }, "Whose: ", h("strong", {}, t.whose)), h("p", {}, t.text, " ", h("a", { href: links[p.id][0] }, links[p.id][1]))); })));

export function outlook(q, places) {
  if (!q.waiting) return "No build is waiting for its turn.";
  const pace = `${num(q.started_last_hour)} started in the last hour`;
  const line = `${plural(q.waiting, "build")} ${q.waiting === 1 ? "waits for its" : "wait for their"} turn: ${places} can run at a time. ${pace}, and ${num(q.arrived_last_hour)} came in. The first in line has waited ${since(q.oldest_at)}.`;
  if (!q.empty_in) return `${line} It is too early to say how long the line will take.`;
  return `${line} At the pace of the last three hours the line is empty in ${hours(q)}, if nothing new comes in.`;
}
export function hours(q) {
  const [fast, slow] = q.empty_in.map((ms) => Math.max(1, Math.round(ms / HOUR)));
  return fast === slow ? `about ${plural(fast, "hour")}` : `${fast} to ${slow} hours`;
}

/** On a phone the rows are laid out as blocks, and browsers then forget that it is a table: say it. */
export function table(el) {
  el.setAttribute("role", "table");
  for (const [selector, role] of [["thead, tbody", "rowgroup"], ["tr", "row"], ["thead th", "columnheader"], ["tbody th", "rowheader"], ["td", "cell"]]) el.querySelectorAll(selector).forEach((x) => x.setAttribute("role", role));
  return el;
}

/** A list of builds: one page of them, and how many there are. */
export function buildList(rows, total, page = 1) {
  if (!rows.length) return h("p", { class: "empty" }, "None at the moment.");
  const size = 100;
  return h("div", {},
    table(h("table", { class: "list" },
      h("thead", {}, h("tr", {}, ["Package", "State", "Jobs done", "When"].map((t) => h("th", { scope: "col" }, t)))),
      h("tbody", {}, rows.map((b) => h("tr", {},
        h("th", { scope: "row" }, packageLink(b), " ", streamTag(b.stream)),
        h("td", { class: "what" }, h("span", { class: "result" }, mark(stateOf(b)), resultWord(b)), why(b) && h("span", { class: "fine" }, why(b)), late(b) && h("span", { class: "fine" }, "waits for the registry")),
        h("td", { class: "n" }, b.started_at ? `${b.done} of ${b.total}` : "not started"),
        h("td", { class: "fine" }, b.finished_at ? time(b.finished_at, ago(b.finished_at)) : b.started_at ? `started ${ago(b.started_at)}` : `in line for ${since(b.queued_at)}`)))))),
    total > size && h("nav", { class: "pages", "aria-label": "Pages" },
      page > 1 && h("a", { href: to({ ...viewOf(), page: page - 1 }) }, "Previous 100"),
      h("span", {}, `${num((page - 1) * size + 1)} to ${num((page - 1) * size + rows.length)} of ${num(total)}`),
      page * size < total && h("a", { href: to({ ...viewOf(), page: page + 1 }) }, "Next 100")));
}
const viewOf = () => Object.fromEntries(Object.entries(params).filter(([k]) => !["state", "builds", "link"].includes(k)));
export const late = (b) => b.finished_at && !b.delivered_at && clock - b.finished_at > LATE;
/** The page of builds that the address asks for, as the scheduler would send it. */
export function listed(world, query) {
  const all = world.select(query);
  const page = Math.max(1, Number(query.page) || 1);
  return { total: all.length, page, rows: all.slice((page - 1) * 100, page * 100).map(world.line) };
}

/** Every job of a build: what, how it went, how long it waited and ran, and its log. */
export const jobTable = (jobs, usual, caption) => table(h("table", { class: "jobs" }, h("caption", {}, caption),
  h("thead", {}, h("tr", {}, ["Job", "State", "Waited for a machine", "Ran", "Log"].map((t) => h("th", { scope: "col" }, t)))),
  h("tbody", {}, jobs.map((j) => {
    const [shape, word] = !j.ready_at ? ["waiting", "comes later"] : !j.started_at ? ["queued", "waits for a machine"] : !j.finished_at ? ["running", "running"]
      : j.result === "failed" ? (CAUSES[j.cause].own ? ["failed", "failed"] : ["stopped", "stopped"]) : j.result === "advice" ? ["advice", "has advice"] : ["passed", "passed"];
    const waited = j.ready_at && (j.started_at ?? clock) - j.ready_at;
    const ran = j.started_at && (j.finished_at ?? clock) - j.started_at;
    return h("tr", {}, h("th", { scope: "row" }, jobName(j.kind, j.arch)),
      h("td", { class: "what" }, h("span", { class: "result" }, mark(shape), word), j.cause && h("span", { class: "fine" }, CAUSES[j.cause].title)),
      h("td", { class: j.ready_at ? "n" : "n none", "data-label": "waited" }, j.ready_at ? span(waited) : "–"),
      h("td", { class: ran ? "n" : "n none", "data-label": "ran" }, ran ? span(ran) : "–", ran && !j.finished_at && usual[j.kind][0] ? h("span", { class: "fine" }, `usually ${span(usual[j.kind][0])}`) : null),
      h("td", { class: j.started_at ? null : "none" }, j.started_at ? outside("the job's log on GitHub", `Log: ${jobName(j.kind, j.arch)}`, "Log") : "–"));
  }))));
export const jobLegend = () => legend([
  [mark("passed"), "passed", "no error"], [mark("failed"), "failed", "an error in the package"], [mark("stopped"), "stopped", "a machine or a download failed, not the package"],
  [mark("advice"), "has advice", "BiocCheck suggests changes; this never fails a build"], [mark("running"), "running", "on a machine now"],
  [mark("queued"), "waits for a machine", "ready to run, no machine yet"], [mark("waiting"), "comes later", "needs the jobs before it"]]);

/** The answer for one build, in a sentence. */
export function answer(b, usualBuild, place) {
  const usual = usualBuild[0] ? ` Half of all builds need less than ${span(usualBuild[0])}, nine in ten less than ${span(usualBuild[1])}.` : "";
  if (!b.started_at) return `Seen, and waiting for its turn as number ${num(place)} in line.`;
  if (!b.finished_at) return `Building now, for ${since(b.started_at)}. ${b.done} of its ${b.total} jobs are done.${why(b) ? ` One went wrong: ${why(b).toLowerCase()}.` : ""}${usual}`;
  const end = b.result === "passed" ? "Passed" : b.result === "failed" ? `Failed: ${why(b).replace(/^./, (c) => c.toLowerCase())}` : `Stopped, and not because of the package: ${why(b).replace(/^./, (c) => c.toLowerCase())}. It has to be repeated by the team that runs this system`;
  return `${end}, ${ago(b.finished_at)}.${!late(b) ? "" : " The registry has not confirmed the result yet."}`;
}
export const STREAM_NAMES = { devel: "devel, the next version of Bioconductor", release: "release, the current version of Bioconductor" };
export const commitLine = (b) => h("p", { class: "commit" }, "Commit ", outside("the commit on code.bioconductor.org", `Commit ${b.sha}`, b.sha), " ", h("q", {}, b.subject), ", made ", time(b.committed_at, ago(b.committed_at)), b.queued_at ? [", seen here ", time(b.queued_at, ago(b.queued_at))] : null, ".");

/** The view for a name that no package has. */
export function notFound(typed) {
  const found = findPackages(typed);
  return h("section", {}, h("h1", { tabindex: "-1" }, `There is no package called ${typed}`),
    h("p", {}, found.names.length ? `${plural(found.total, "package has", "packages have")} that in the name:` : "Look at the spelling. Only Bioconductor's software packages are built here, not data packages and not those of CRAN."),
    h("ul", { class: "names" }, found.names.map((name) => h("li", {}, h("a", { href: to({ package: name }) }, name)))));
}

// ---- The page and its connection ----

/**
 * Show a design. view(world, params) makes the data the scheduler would send for this address, as
 * plain JSON, and draw(data) makes the page's parts from that alone.
 */
export function start(name, view, draw) {
  // Someone who types "deseq2" gets the page of DESeq2.
  if (params.package) {
    const { exact } = findPackages(params.package);
    if (exact && exact !== params.package) return location.replace(to({ package: exact }));
  }
  ribbon();
  // Following a link starts the page anew. Keep the invented world's start, so that it goes on instead of beginning again.
  const key = `design-${params.state}-${params.builds}`;
  const lost = params.link === "lost";
  let begun = Number(sessionStorage.getItem(key));
  if (!(Date.now() - begun < 30 * MIN)) sessionStorage.setItem(key, begun = Date.now());
  const world = createWorld(params.state, begun, { builds: params.builds === "0" ? 0 : null });
  const heard = lost ? Date.now() - 4 * MIN : 0;
  let paused = false;
  let known = null;

  const update = () => {
    if (!lost) world.advance(Date.now());
    clock = world.now;
    const data = JSON.parse(JSON.stringify(view(world, params)));
    show(draw(data).filter(Boolean));
    const problems = data.problems?.map((p) => p.id).join();
    if (known !== null && problems !== undefined && problems !== known) $("announce").textContent = "The list of problems has changed.";
    known = problems ?? known;
    freshness();
  };
  const freshness = () => {
    const at = lost ? heard : clock;
    const state = lost ? "lost" : paused ? "paused" : "live";
    $("fresh").dataset.state = document.documentElement.dataset.link = state;
    $("fresh-text").textContent = lost ? `Connection lost. This is how it was at ${hourOf(at)}, ${span(Date.now() - at)} ago. Trying again.`
      : paused ? `Paused at ${hourOf(at)}.` : `Live, as of ${new Date(at).toLocaleTimeString("en-US", { hourCycle: "h23" })}.`;
    $("pause").hidden = lost;
    $("pause").textContent = paused ? "Go on" : "Pause updates";
  };
  $("pause").onclick = () => { paused = !paused; if (!paused) update(); freshness(); };
  update();
  document.title = `${document.querySelector("main h1")?.textContent ?? name} · ${name}`;
  setInterval(() => { if (!paused && !lost && !document.hidden) update(); else freshness(); }, 5000);
}

/** Put the parts on the page, but touch only those that changed, and keep the keyboard where it was. */
function show(parts) {
  const main = $("main");
  parts.forEach((part, i) => {
    const old = main.children[i];
    if (!old) return main.append(part);
    const open = [...old.querySelectorAll("details")];
    part.querySelectorAll("details").forEach((d, n) => (d.open = open[n]?.open ?? d.open));
    // A part marked with data-keep is made once: someone may be typing in it.
    if (old.isEqualNode(part) || (part.dataset.keep && part.dataset.keep === old.dataset.keep)) return;
    const focus = old.contains(document.activeElement) ? document.activeElement.getAttribute("href") : null;
    old.replaceWith(part);
    if (focus) part.querySelector(`a[href="${CSS.escape(focus)}"]`)?.focus({ preventScroll: true });
  });
  while (main.children.length > parts.length) main.lastElementChild.remove();
}

/** Says that everything is invented, and switches between the states. Not part of the designs. */
function ribbon() {
  const here = viewOf();
  const choice = (text, view, current) => h("a", { href: to({ ...here, ...view }), "aria-current": current ? "true" : null }, text);
  $("ribbon").append(h("p", {}, h("strong", {}, "Mockup. Every state, commit, number and time is invented. "), "Whatever fails here belongs to made-up packages, whose names start with “toy”."),
    h("nav", { "aria-label": "States of the mockup" }, STATES.map((s) => choice(s, { state: s, builds: "" }, s === params.state && !params.builds)),
      choice("no builds", { state: "quiet", builds: 0 }, params.builds === "0"),
      choice(params.link === "lost" ? "restore connection" : "lose connection", { link: params.link === "lost" ? "" : "lost" }), h("a", { href: "../" }, "all designs")));
}
