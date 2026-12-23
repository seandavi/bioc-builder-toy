// Invented data for the three dashboard designs (seandavi/bioc-infrastructure#391).
//
// createWorld() plays 24 hours of commits, builds and machines and stops at the present; advance()
// lets it go on, so the pages move. Nothing here was measured or fetched. The rules are the real
// ones, simplified: which jobs a build has and what each waits for (.github/workflows), GitHub's
// limits of 500 jobs and 50 macOS jobs, one automatic build per commit, a registry that confirms.
//
// Package names are real, but whatever goes wrong here goes wrong for made-up packages only, whose
// names start with "toy".

import NAMES from "./names.js";

export const MIN = 60000;
export const HOUR = 60 * MIN;
export const DAY = 24 * HOUR;
export const STATES = ["quiet", "busy", "release", "trouble"];
export const PLATFORMS = ["macos", "windows", "linux"];

const TOY_NAMES = ["Align", "Array", "Atlas", "Batch", "Bind", "Cell", "Chip", "Clust", "Count", "Cyto", "Depth", "Diff", "Exon",
  "Fast", "Flow", "Gene", "Graph", "Heat", "Join", "Kmer", "Lipid", "Loop", "Map", "Mass", "Merge", "Motif", "Norm", "Path", "Peak",
  "Phylo", "Plot", "Probe", "Quant", "Range", "Read", "Ribo", "Scan", "Seq", "Site", "Spot", "Tree", "Trim", "Var", "View"]
  .flatMap((word) => ["", "Kit", "Lite", "Pro", "Tools"].map((end) => `toy${word}${end}`));
export const isToy = (name) => name.startsWith("toy");
export const PACKAGES = [...NAMES, ...TOY_NAMES].sort((a, b) => a.localeCompare(b, "en", { sensitivity: "base" }));

const STREAM = { devel: { branch: "devel", version: "3.25" }, release: { branch: "RELEASE_3_24", version: "3.24" } };
const SUBJECTS = ["Bump version", "Update the vignette", "Add a unit test", "Fix a typo in the manual", "Use the new accessor", "Tidy the examples", "Update NEWS", "Speed up a loop", "Merge branch 'main'"];

// Typical minutes of each kind of job. `what` is how the pages call it.
export const JOBS = {
  prepare: { platform: "linux", minutes: 0.6, what: "Look up the commit" },
  source: { platform: "linux", minutes: 4, what: "Make the source package" },
  linux: { platform: "linux", minutes: 9, what: "Build and check on Linux" },
  windows: { platform: "windows", minutes: 13, what: "Build and check on Windows" },
  macos: { platform: "macos", minutes: 11, what: "Build and check on macOS" },
  advice: { platform: "linux", minutes: 4, what: "Advice on style (BiocCheck)" },
  container: { platform: "linux", minutes: 5, what: "Container image" },
  report: { platform: "linux", minutes: 0.7, what: "Write the report" },
  deliver: { platform: "linux", minutes: 0.7, what: "Send to the registry" },
};

// Why a build stopped. own: the package's own failure; the others say nothing about the package.
export const CAUSES = {
  source: { own: true, title: "The source package could not be made" },
  install: { own: true, title: "The package did not install" },
  check: { own: true, title: "R CMD check found an error" },
  tests: { own: true, title: "The package's tests failed" },
  machine: { own: false, title: "The machine was lost during the job" },
  download: { own: false, title: "Could not download the packages it depends on" },
};

/** What each state is made of. Times are minutes before now; rates are commits an hour. */
const SCENES = {
  quiet: { maxBuilds: 20, rates: [[DAY / MIN, 1.6]], toys: 0.12, last: [["limma", "release", 12], ["tximport", "devel", 5]] },
  // A wave of commits to packages with compiled code and slow checks. With an ordinary mix, 88 builds
  // keep only about 300 machines busy: jobs of one build end at different times.
  busy: { maxBuilds: 88, rates: [[DAY / MIN, 6], [900, 130], [840, 12], [430, 90], [370, 12], [180, 9], [23, 1500], [19, 50]], toys: 0.12, stuck: 131, wave: 23.5, release: 0.7 },
  release: { maxBuilds: 100, rates: [[DAY / MIN, 5], [8 * 60, 0]], toys: 0.06, all: 8 * 60 },
  trouble: { maxBuilds: 88, rates: [[DAY / MIN, 4], [150, 75]], toys: 0.12, stuck: 128, noMacs: 52, download: 47, registry: 26 },
};

function random(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const hash = (text) => { let n = 7; for (const c of text) n = (Math.imul(n, 31) + c.charCodeAt(0)) | 0; return n; };
const hex = (rnd, n) => Array.from({ length: n }, () => "0123456789abcdef"[Math.floor(rnd() * 16)]).join("");
const pick = (rnd, list) => list[Math.floor(rnd() * list.length)];
export const median = (list) => (list.length ? [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)] : null);
/** The value that nine in ten do not exceed. */
export const nineInTen = (list) => (list.length ? [...list].sort((a, b) => a - b)[Math.ceil(list.length * 0.9) - 1] : null);

const TICK = 5000;
/** A delivery that takes longer than this is shown as missing. */
export const LATE = 5 * MIN;

/** `builds`: with 0, a quiet state in which nothing runs at all. */
export function createWorld(state = "busy", now = Date.now(), { builds = null } = {}) {
  const scene = SCENES[state];
  const rnd = random(hash(state));
  const start = now - DAY;
  const since = (minutes) => (minutes ? now - minutes * MIN : Infinity);
  const noMacs = since(scene.noMacs), download = since(scene.download), registryOut = since(scene.registry);

  const w = {
    state, now: start,
    limits: { jobs: 500, macos: 50, builds: scene.maxBuilds },
    packages: PACKAGES.length,
    feedEvery: 5 * MIN, feedAt: start,
    builds: [], // every build of the last 24 hours, oldest commit first
    queue: [], active: [], // builds
    waiting: { macos: [], windows: [], linux: [] }, running: [], // jobs
    ended: [], // jobs of the last 24 hours, in the order they ended
    history: [], // every quarter of an hour: machines in use and jobs waiting, per platform, builds started and waiting
  };
  let jobId = 70000000;
  let undelivered = []; // finished, and not confirmed by the registry
  const late = () => undelivered.filter((b) => b.finished_at < w.now - LATE);

  // ---- Commits to come ----

  const commits = [];
  const used = new Map(); // package/stream -> time of its last commit, so that none has two builds at once
  function commit(at, name, stream) {
    const key = `${name}/${stream}`;
    if (at - (used.get(key) ?? 0) < 3 * HOUR) return;
    used.set(key, at);
    commits.push({ at, name, stream });
  }
  function arrivals(from, to, rate) {
    for (let t = from + (-Math.log(1 - rnd()) * HOUR) / rate; t < to; t += (-Math.log(1 - rnd()) * HOUR) / rate) {
      const toys = t >= download - 12 * MIN && rnd() < 0.8 || rnd() < scene.toys;
      commit(t, pick(rnd, toys ? TOY_NAMES : NAMES), rnd() < (scene.release ?? 0.45) ? "release" : "devel");
    }
  }
  if (scene.stuck) commit(now - scene.stuck * MIN, "toySpotLite", "devel"); // its Windows job will not end
  const quietEnd = state === "quiet" ? now - 75 * MIN : now + HOUR; // before its two last builds
  scene.rates.forEach(([ago, rate], i) => {
    const next = scene.rates[i + 1]?.[0];
    if (rate) arrivals(now - ago * MIN, next ? now - next * MIN : quietEnd, rate);
  });
  if (state === "quiet") {
    if (builds !== 0) for (const [name, stream, ago] of scene.last) commit(now - ago * MIN, name, stream);
    arrivals(now + 8 * MIN, now + HOUR, 6);
  }
  if (scene.all) {
    // A Bioconductor release: every package gets a new version number on both branches within two hours.
    for (const name of PACKAGES) for (const stream of ["release", "devel"]) commit(now - scene.all * MIN + rnd() * 2 * HOUR, name, stream);
  }
  commits.sort((a, b) => a.at - b.at);

  // ---- Builds and their jobs ----

  function newBuild({ at, name, stream }) {
    const own = random(hash(name));
    const wave = at > since(scene.wave);
    const sha = hex(rnd, 40);
    const b = {
      id: `${name}-${sha.slice(0, 8)}-${hex(rnd, 8)}`, package: name, stream, ...STREAM[stream], sha, subject: scene.all && at > now - scene.all * MIN ? "Bump version for the release" : pick(rnd, SUBJECTS),
      size: Math.exp((own() + own() + own() - 1.5) * 1.1), compiled: own() < (wave ? 0.95 : 0.35), slow: wave ? 17 : 0,
      committed_at: at - (1 + rnd() * 6) * MIN, queued_at: at, started_at: null, finished_at: null,
      result: null, cause: null, delivered_at: null, jobs: [], phase: -1, fate: null, run_id: null,
    };
    // What will go wrong, decided at the start. Made-up packages only.
    if (name === "toySpotLite") b.fate = { kind: "windows", cause: "tests", minutes: 5 * 60 };
    else if (isToy(name)) {
      const luck = rnd();
      if (luck < 0.05) b.fate = { kind: "source", cause: "source" };
      else if (luck < 0.32) b.fate = { kind: pick(rnd, ["linux", "windows", "windows"]), cause: pick(rnd, ["install", "check", "check", "tests"]) };
      else if (luck < 0.4) b.fate = { kind: pick(rnd, ["windows", "linux"]), cause: "machine" };
    }
    w.builds.push(b);
    w.queue.push(b);
  }

  /** The jobs of a phase, each with what it runs on. After a source package that failed there is nothing to check. */
  function phaseOf(b, phase) {
    const usable = !b.jobs.some((j) => j.kind === "source" && j.result === "failed");
    if (phase === 0) return [["prepare", "x86_64"]];
    if (phase === 1) return [["source", "x86_64"]];
    if (phase === 2) return !usable ? [] : [
      ["linux", "x86_64"], ...(b.compiled ? [["linux", "arm64"]] : []), ["windows", "x86_64"], ...(b.compiled ? [["windows", "arm64"]] : []),
      ...(b.stream === "release" ? [["macos", "arm64"], ...(b.compiled ? [["macos", "x86_64"]] : [])] : []), ["advice", "x86_64"]];
    if (phase === 3) return usable ? [["container", "x86_64"], ["container", "arm64"]] : [];
    return phase === 4 ? [["report", "x86_64"]] : [["deliver", "x86_64"]];
  }

  function nextPhase(b, t) {
    b.phase++;
    if (b.phase > 5) return finish(b, t);
    const jobs = phaseOf(b, b.phase);
    if (!jobs.length) return nextPhase(b, t);
    for (const [kind, arch] of jobs) {
      const job = { id: jobId++, build: b, kind, arch, platform: JOBS[kind].platform, ready_at: t, started_at: null, finished_at: null, ends_at: null, result: null };
      b.jobs.push(job);
      w.waiting[job.platform].push(job);
    }
  }

  function startJob(job, t) {
    const b = job.build;
    const small = ["prepare", "report", "deliver"].includes(job.kind);
    let minutes = JOBS[job.kind].minutes * (small ? 1 : b.size) * (0.75 + rnd() * 0.5) + (["linux", "windows", "macos", "advice"].includes(job.kind) ? b.slow : 0) + 0.3;
    job.started_at = t;
    if (isToy(b.package) && job.platform === "windows" && t > download && rnd() < 0.92) {
      job.fails = "download";
      minutes = 1 + rnd() * 2;
    } else if (b.fate?.kind === job.kind && !job.fails) {
      job.fails = b.fate.cause;
      minutes = b.fate.minutes ?? minutes;
    }
    job.ends_at = t + minutes * MIN;
    w.running.push(job);
  }

  function endJob(job) {
    job.finished_at = job.ends_at;
    job.result = job.fails ? "failed" : job.kind === "advice" && isToy(job.build.package) ? "advice" : "passed";
    job.cause = job.fails ?? null;
    w.ended.push(job);
  }

  function finish(b, t) {
    const causes = b.jobs.map((j) => j.cause).filter(Boolean);
    b.finished_at = t;
    b.cause = causes.find((c) => CAUSES[c].own) ?? causes[0] ?? null; // a failure of its own counts more
    b.result = !b.cause ? "passed" : CAUSES[b.cause].own ? "failed" : "stopped";
    undelivered.push(b);
    w.active = w.active.filter((x) => x !== b);
  }

  // ---- Time ----

  let next = 0;
  function tick(t) {
    while (next < commits.length && commits[next].at <= t) newBuild(commits[next++]);
    const still = [];
    const touched = new Set();
    for (const job of w.running) if (job.ends_at <= t) { endJob(job); touched.add(job.build); } else still.push(job);
    w.running = still;
    for (const b of touched) if (b.jobs.every((j) => j.finished_at)) nextPhase(b, Math.max(...b.jobs.map((j) => j.finished_at)));
    while (w.queue.length && w.active.length < w.limits.builds) {
      const b = w.queue.shift();
      b.started_at = t;
      b.run_id = 50000000000 + jobId;
      w.active.push(b);
      nextPhase(b, t);
    }
    let macs = w.running.reduce((n, j) => n + (j.platform === "macos"), 0);
    for (const platform of ["linux", "windows", "macos"]) {
      const line = w.waiting[platform];
      // Every job waits a few seconds for its machine; more when there is none.
      while (line.length && w.running.length < w.limits.jobs && line[0].ready_at <= t - 8000) {
        if (platform === "macos" && (macs >= w.limits.macos || t >= noMacs)) break;
        if (platform === "macos") macs++;
        startJob(line.shift(), t);
      }
    }
    if (t < registryOut && undelivered.length) {
      undelivered = undelivered.filter((b) => { if (t - b.finished_at < 20000) return true; b.delivered_at = t; return false; });
    }
    if (t - w.feedAt >= w.feedEvery) w.feedAt = t;
    if (t % (15 * MIN) < TICK) {
      const running = { macos: 0, windows: 0, linux: 0 };
      for (const j of w.running) running[j.platform]++;
      w.history.push({ at: t, running, waiting: Object.fromEntries(PLATFORMS.map((p) => [p, w.waiting[p].length])), builds: w.active.length, queued: w.queue.length });
    }
    w.now = t;
  }
  function advance(to) {
    while (w.now + TICK <= to) tick(w.now + TICK);
    const old = w.now - DAY;
    w.builds = w.builds.filter((b) => !b.finished_at || b.finished_at > old);
    w.ended = w.ended.filter((j) => j.finished_at > old);
    w.history = w.history.filter((x) => x.at > old);
  }
  advance(now);
  w.advance = advance;

  // ---- What the designs ask of it ----

  /** Troubles that are no package's fault, each with whose it is. */
  w.problems = () => {
    const list = [];
    if (w.now > noMacs) {
      list.push({ id: "macs", who: "GitHub", since: noMacs, count: w.waiting.macos.length });
    }
    if (w.now > download) {
      list.push({ id: "download", who: "a shared cause", since: download, count: w.builds.filter((b) => b.jobs.some((j) => j.cause === "download")).length });
    }
    if (w.now > registryOut) list.push({ id: "registry", who: "the registry", since: registryOut, count: late().length });
    return list;
  };

  /** How fast the queue moved in each half hour of the last three hours that had a queue, and how long it will take at that pace. */
  w.queueOutlook = () => {
    const paces = [];
    for (let i = 0; i < 6; i++) {
      const to = w.now - i * 30 * MIN, from = to - 30 * MIN;
      const samples = w.history.filter((x) => x.at > from && x.at <= to);
      if (!samples.length || samples.some((x) => !x.queued)) break;
      paces.push(w.builds.filter((b) => b.started_at > from && b.started_at <= to).length * 2);
    }
    const lastHour = (key) => w.builds.filter((b) => b[key] > w.now - HOUR).length;
    return {
      waiting: w.queue.length, oldest_at: w.queue[0]?.queued_at ?? null, started_last_hour: lastHour("started_at"), arrived_last_hour: lastHour("queued_at"),
      // From the fastest to the slowest half hour. Null: too short a record to say anything.
      empty_in: paces.length > 1 && Math.min(...paces) ? [Math.max(...paces), Math.min(...paces)].map((pace) => Math.round((w.queue.length / pace) * 6) * 10 * MIN) : null,
    };
  };

  /** What jobs usually take: the middle one of the last 24 hours, and the time nine in ten stay under. */
  w.usual = () => Object.fromEntries(Object.keys(JOBS).map((kind) => {
    const took = w.ended.filter((j) => j.kind === kind).map((j) => j.finished_at - j.started_at);
    return [kind, [median(took), nineInTen(took)].map((ms) => ms && Math.round(ms / 1000) * 1000)];
  }));
  w.usualBuild = () => {
    const took = w.builds.filter((b) => b.finished_at && b.result === "passed").map((b) => b.finished_at - b.started_at);
    return [median(took), nineInTen(took)];
  };

  /** Macs at work, and jobs that wait for one. Every job waits a few seconds, which does not count. */
  const macLine = () => w.waiting.macos.filter((j) => w.now - j.ready_at >= 30000);
  w.macs = () => ({ taken: w.running.filter((j) => j.platform === "macos").length, waiting: macLine().length });

  /** Finished builds of the last 24 hours, counted. */
  w.counts = () => {
    const n = { building: w.active.length, waiting: w.queue.length, macs: new Set(macLine().map((j) => j.build)).size, passed: 0, failed: 0, stopped: 0, undelivered: late().length, causes: {} };
    for (const b of w.builds) if (b.finished_at) {
      n[b.result]++;
      if (b.cause) n.causes[b.cause] = (n.causes[b.cause] ?? 0) + 1;
    }
    return n;
  };

  /** Builds for a list: show is building, waiting, macs (waiting for one), passed, failed, stopped, undelivered or finished; cause is one of CAUSES. */
  w.select = ({ show, cause, stream }) => {
    const newest = (list) => [...list].sort((a, b) => b.finished_at - a.finished_at);
    const list = cause ? w.builds.filter((b) => b.jobs.some((j) => j.cause === cause)).reverse()
      : show === "building" ? w.active : show === "waiting" ? w.queue : show === "macs" ? [...new Set(macLine().map((j) => j.build))] : show === "undelivered" ? newest(late())
      : newest(w.builds.filter((b) => b.finished_at && (show === "finished" || b.result === show)));
    return stream ? list.filter((b) => b.stream === stream) : list;
  };

  /** Everything known of one package; null when there is none of that name. Builds before the last 24 hours are made up from its name. */
  w.package = (name) => {
    if (!PACKAGES.includes(name)) return null;
    const own = random(hash(`${name} before`));
    return {
      package: name, usual: w.usual(), usual_build: w.usualBuild(),
      streams: ["devel", "release"].map((stream) => {
        const recent = w.builds.filter((b) => b.package === name && b.stream === stream).reverse();
        let at = start - own() * 9 * DAY;
        const older = [0, 1, 2].map(() => {
          const took = (18 + own() * 25) * MIN;
          const b = { id: `${name}-${hex(own, 8)}-${hex(own, 8)}`, package: name, stream, sha: hex(own, 40), subject: pick(own, SUBJECTS), committed_at: at - 6 * MIN, queued_at: at, started_at: at + MIN, finished_at: at + took, delivered_at: at + took + MIN, result: "passed", cause: null, jobs: [] };
          at -= (4 + own() * 40) * DAY;
          return b;
        });
        const place = w.queue.findIndex((b) => b.package === name && b.stream === stream);
        return { stream, ...STREAM[stream], place: place < 0 ? null : place + 1, builds: [...recent, ...older].map((b) => ({ ...line(b), subject: b.subject, committed_at: Math.round(b.committed_at), jobs: jobsOf(b) })) };
      }),
    };
  };

  /** A build's jobs, those still to come included. */
  const jobsOf = (b) => (b.phase === undefined ? [] : [
    ...b.jobs.map((j) => ({ id: j.id, kind: j.kind, arch: j.arch, ready_at: Math.round(j.ready_at), started_at: j.started_at, finished_at: j.finished_at && Math.round(j.finished_at), result: j.result, cause: j.cause })),
    ...(b.finished_at ? [] : [0, 1, 2, 3, 4, 5].filter((phase) => phase > b.phase).flatMap((phase) => phaseOf(b, phase)).map(([kind, arch]) => ({ kind, arch }))),
  ]);

  /** A build as a line of a list. */
  const line = (b) => ({
    id: b.id, package: b.package, stream: b.stream, sha: b.sha.slice(0, 8), result: b.result, cause: b.cause ?? b.jobs.find((j) => j.cause)?.cause ?? null,
    queued_at: Math.round(b.queued_at), started_at: b.started_at, finished_at: b.finished_at && Math.round(b.finished_at), delivered_at: b.delivered_at,
    done: b.jobs.filter((j) => j.finished_at).length, total: b.phase === undefined ? 0 : jobsOf(b).length,
  });
  w.line = line;
  return w;
}

/** The names that contain what was typed, whole words and beginnings first. */
export function findPackages(typed, limit = 40) {
  const text = typed.trim().toLowerCase();
  const rank = (name) => { const n = name.toLowerCase(); return n === text ? 0 : n.startsWith(text) ? 1 : n.includes(text) ? 2 : 3; };
  const found = text ? PACKAGES.filter((name) => rank(name) < 3).sort((a, b) => rank(a) - rank(b)) : [];
  return { exact: found.find((name) => name.toLowerCase() === text) ?? null, total: found.length, names: found.slice(0, limit) };
}
