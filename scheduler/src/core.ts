// The scheduler: all state and every action, over a SQL function, a fetch and a clock, so that
// tests can run it on node:sqlite without network. src/index.ts puts it in a Durable Object.
//
// tick() does whatever is due and is called by the alarm; nextDue() says when to call it again.
// Everything that reads git, queues or dispatches runs under one lock, so an old answer can never
// overwrite a newer one. Webhook events do not take the lock: anything that awaits must re-read its row.
import {
  DELIVERY_GRACE, STREAMS, isLost, isNewer, jobVerdict, judgeRun, nextReceiptCheck,
  percentile, stageCells, statusRank, whyBuild,
  type GithubJob, type Job, type Mode, type Reason, type Stream, type Verdict,
} from "./decide.ts";
import { NoSuchRepository, isPackageName, parseBranchHeads, parseFeed, parseManifest, parseVersions } from "./sources.ts";

export const REPO = "seandavi/bioc-builder-toy";
const WORKFLOW = "build-package.yml";
/** The ref every build is dispatched on; the registry takes builds from no other. */
const REF = "main";
const API = `https://api.github.com/repos/${REPO}/actions`;
const GIT = "https://git.bioconductor.org/packages";
const FEEDS: Record<Stream, string> = {
  devel: "https://bioconductor.org/developers/rss-feeds/gitlog.xml",
  release: "https://bioconductor.org/developers/rss-feeds/gitlog.release.xml",
};
const manifestUrl = (branch: string) => `https://raw.githubusercontent.com/bioc/manifest/${branch}/software.txt`;
const CONFIG_URL = "https://bioconductor.org/config.yaml";
const REGISTRY = "https://registry.bioconductor.org/v1/builds";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

// Politeness to git.bioconductor.org: 5 requests at a time, 100 per alarm, a pause between alarms.
// A sweep of 2,545 packages takes about 12 minutes.
const FEED_EVERY = 5 * MINUTE;
const SWEEP_EVERY = 4 * HOUR;
const SWEEP_BATCH = 100;
const SWEEP_PAUSE = 20 * SECOND;
const GIT_CONCURRENCY = 5;
/** A batch that mostly fails is tried this often, 10 minutes apart, before the sweep moves on without it. */
const SWEEP_TRIES = 3;
/** Feed entries confirmed per check; the rest wait for the next one. */
const FEED_CONFIRMS = 50;
/** Checks in which git may fail to confirm a feed entry before it is left to the sweep. */
const FEED_TRIES = 5;
/** A head the sweep found counts as missed by the feed after this long. */
const FEED_MISS_AFTER = HOUR;

const DISPATCH_TIMEOUT = 20 * SECOND;
/** How long an unanswered dispatch may take to show up as a run before a person has to look. */
const DISPATCH_GRACE = 10 * MINUTE;
/** Pages of 100 runs searched for it, all started since the dispatch. */
const SEARCH_PAGES = 5;
/** Ask GitHub about a run that no webhook has mentioned for this long. */
const FOLLOW_EVERY = 10 * MINUTE;
/** Wait after a run ends for job events still on their way. */
const SETTLE_AFTER = MINUTE;
/** A run whose jobs GitHub will not list is given up on after this long, without a retry. */
const SETTLE_BY = DAY;

/** The trial's limit on what may be dispatched at all. */
export const MAX_BUILD_LIST = 20;

// History is kept for a year, and never more rows than this. build_keys, which prevents repeated
// builds, is separate and does not depend on it.
const KEEP = 365 * DAY;
export const KEEP_ROWS = { decisions: 50_000, commits: 50_000, attempts: 5_000, jobs: 5_000 };

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
  // The watch list: which streams' manifests name the package.
  `CREATE TABLE IF NOT EXISTS packages (package TEXT PRIMARY KEY, devel INTEGER NOT NULL, release INTEGER NOT NULL)`,
  // last_sha and last_epoch: the key last acted on (attempt, would-build, or the baseline).
  `CREATE TABLE IF NOT EXISTS heads (package TEXT, branch TEXT, sha TEXT NOT NULL, seen_at INTEGER NOT NULL,
     last_sha TEXT NOT NULL, last_epoch INTEGER NOT NULL, PRIMARY KEY (package, branch)) WITHOUT ROWID`,
  // Commits seen since the baseline, with the time each signal first showed them. is_head: git
  // confirmed it as a branch head (0: the feed named it, but the head was another commit).
  `CREATE TABLE IF NOT EXISTS commits (id INTEGER PRIMARY KEY, package TEXT NOT NULL, stream TEXT NOT NULL,
     branch TEXT NOT NULL, sha TEXT NOT NULL, subject TEXT, committed_at INTEGER, first_signal TEXT NOT NULL,
     first_at INTEGER NOT NULL, feed_at INTEGER, sweep_at INTEGER, is_head INTEGER NOT NULL, UNIQUE (package, branch, sha))`,
  `CREATE INDEX IF NOT EXISTS commits_at ON commits (first_at)`,
  `CREATE TABLE IF NOT EXISTS decisions (id INTEGER PRIMARY KEY, at INTEGER NOT NULL, kind TEXT NOT NULL,
     package TEXT, stream TEXT, branch TEXT, sha TEXT, epoch INTEGER, reason TEXT, signal TEXT, detail TEXT)`,
  `CREATE INDEX IF NOT EXISTS decisions_kind ON decisions (kind, at)`,
  `CREATE INDEX IF NOT EXISTS decisions_package ON decisions (package, id)`,
  // At most one automatic build of a key, and one more after an infrastructure failure: the primary
  // key is what enforces it. claim: auto, retry, or would (a dry run's would-build).
  `CREATE TABLE IF NOT EXISTS build_keys (package TEXT, branch TEXT, sha TEXT, epoch INTEGER, claim TEXT, at INTEGER NOT NULL,
     PRIMARY KEY (package, branch, sha, epoch, claim)) WITHOUT ROWID`,
  // One row per attempt. state: queued -> dispatching -> running -> finished, or superseded; from
  // dispatching to review when GitHub never said whether a run started. claim: the attempt's row in
  // build_keys, given back if it is superseded; null for a build asked for by hand.
  // next_check: when followAttempts() has something to do for the row; what depends on the state.
  `CREATE TABLE IF NOT EXISTS attempts (id TEXT PRIMARY KEY, package TEXT NOT NULL, stream TEXT NOT NULL,
     branch TEXT NOT NULL, sha TEXT NOT NULL, epoch INTEGER NOT NULL, reason TEXT NOT NULL, claim TEXT, retry_of TEXT,
     state TEXT NOT NULL, queued_at INTEGER NOT NULL, dispatched_at INTEGER, run_id INTEGER, run_attempt INTEGER,
     run_status TEXT, started_at INTEGER, finished_at INTEGER, conclusion TEXT, settled INTEGER NOT NULL DEFAULT 0,
     verdict TEXT, detail TEXT, delivery TEXT, delivered_at INTEGER, next_check INTEGER)`,
  `CREATE INDEX IF NOT EXISTS attempts_state ON attempts (state, queued_at)`,
  `CREATE INDEX IF NOT EXISTS attempts_run ON attempts (run_id)`,
  `CREATE INDEX IF NOT EXISTS attempts_check ON attempts (next_check)`,
  `CREATE INDEX IF NOT EXISTS attempts_finished ON attempts (finished_at)`,
  `CREATE INDEX IF NOT EXISTS attempts_package ON attempts (package, stream)`,
  // By run id, not attempt id: a job event may arrive before its run is known to be ours.
  `CREATE TABLE IF NOT EXISTS jobs (job_id INTEGER PRIMARY KEY, run_id INTEGER NOT NULL, run_attempt INTEGER NOT NULL,
     name TEXT NOT NULL, status TEXT NOT NULL, conclusion TEXT, started_at INTEGER, completed_at INTEGER,
     lost INTEGER NOT NULL, verdict TEXT, seen_at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS jobs_run ON jobs (run_id)`,
];

type Value = string | number | null;
export type Sql = (query: string, ...args: Value[]) => Record<string, any>[];

export interface Deps {
  sql: Sql;
  fetch: (url: string, init?: RequestInit) => Promise<Response>;
  now: () => number;
  /** scheduler/build-list.json: the only packages that may be dispatched, MAX_BUILD_LIST at most. */
  buildList: string[];
  githubToken?: string | undefined;
  /** Something a dashboard shows has changed. */
  changed?: () => void;
}

interface Settings {
  mode: Mode;
  paused: boolean;
  max_active: number;
  epoch: Record<Stream, number>;
  versions: Record<Stream, string>;
}

const DEFAULTS: Settings = {
  mode: "dry-run",
  paused: false,
  max_active: 3,
  epoch: { devel: 1, release: 1 },
  versions: { devel: "3.25", release: "3.24" },
};

type Claim = "auto" | "retry";

interface Attempt {
  id: string;
  package: string;
  stream: Stream;
  branch: string;
  sha: string;
  epoch: number;
  reason: Reason;
  claim: Claim | null;
  retry_of: string | null;
  state: "queued" | "dispatching" | "review" | "running" | "finished" | "superseded";
  queued_at: number;
  dispatched_at: number | null;
  run_id: number | null;
  run_attempt: number | null;
  run_status: string | null;
  started_at: number | null;
  finished_at: number | null;
  conclusion: string | null;
  settled: number;
  verdict: Verdict | "dispatch-error" | null;
  detail: string | null;
  delivery: "pending" | "delivered" | "undelivered" | null;
  delivered_at: number | null;
  next_check: number | null;
}

/** The fields read from a workflow run; a webhook's workflow_run and the REST object both fit. */
export interface GithubRun {
  id: number;
  path: string;
  event: string;
  head_branch: string | null;
  run_attempt: number;
  display_title: string;
  status: string;
  conclusion: string | null;
  created_at: string;
  run_started_at?: string | null;
  updated_at: string;
}

type Signal = "feed" | "sweep" | "manual";
type Wanted = Pick<Attempt, "package" | "stream" | "branch" | "sha" | "epoch" | "reason"> & { signal?: Signal };

/** Whether a run is one this scheduler could have started: exactly this workflow, dispatched on main. */
function isDispatchedBuild(run: GithubRun): boolean {
  const file = `.github/workflows/${WORKFLOW}`;
  // GitHub documents the path both with and without the ref.
  return [file, `${file}@${REF}`, `${file}@refs/heads/${REF}`].includes(run.path) && run.event === "workflow_dispatch" && run.head_branch === REF;
}

/** The correlation id at the end of a run's title; the text before it comes from whoever dispatched. */
const correlationId = (run: GithubRun) => run.display_title.match(/\[([A-Za-z0-9.-]+)\]$/)?.[1];

/** A refusal the caller of an admin route should see, with its HTTP status. */
export class Refused extends Error {
  status: 400 | 403 | 404 | 409 | 502;
  constructor(status: Refused["status"], message: string) {
    super(message);
    this.status = status;
  }
}

const ms = (iso: string | null | undefined): number | null => {
  const t = Date.parse(iso ?? "");
  return Number.isNaN(t) ? null : t;
};
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 200);

async function pool<T>(items: T[], size: number, work: (item: T) => Promise<void>): Promise<void> {
  const queue = items.values();
  await Promise.all(Array.from({ length: size }, async () => {
    for (const item of queue) await work(item);
  }));
}

export class SchedulerCore {
  private sql: Sql;
  private deps: Deps;
  private buildList: Set<string>;
  /** Why nothing may be dispatched, if the build list is not acceptable. */
  private listProblem: string | null = null;
  private lock: Promise<unknown> = Promise.resolve();

  constructor(deps: Deps) {
    this.deps = deps;
    this.sql = deps.sql;
    this.buildList = new Set(deps.buildList.filter(isPackageName));
    if (this.buildList.size > MAX_BUILD_LIST) {
      this.listProblem = `build-list.json names ${this.buildList.size} packages and the limit is ${MAX_BUILD_LIST}: nothing is dispatched.`;
    }
    for (const statement of SCHEMA) this.sql(statement);
  }

  // ---- Stored values ----

  private get<T>(key: string): T | null {
    const row = this.sql("SELECT value FROM kv WHERE key = ?", key)[0];
    return row ? JSON.parse(row.value) : null;
  }
  private put(key: string, value: unknown) {
    this.sql("INSERT INTO kv VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value", key, JSON.stringify(value));
  }

  get settings(): Settings {
    return { ...DEFAULTS, ...this.get<Partial<Settings>>("settings") };
  }
  branch(stream: Stream, settings = this.settings): string {
    return stream === "devel" ? "devel" : `RELEASE_${settings.versions.release.replace(".", "_")}`;
  }
  private attempt(id: string): Attempt | null {
    return (this.sql("SELECT * FROM attempts WHERE id = ?", id)[0] as Attempt) ?? null;
  }
  /** Every job event of a run, earlier attempts included: for the dashboard, not for judging. */
  private jobs(runId: number | null): Job[] {
    return runId === null ? [] : (this.sql("SELECT * FROM jobs WHERE run_id = ? ORDER BY job_id", runId) as unknown as Job[]);
  }
  private activeCount(): number {
    return this.sql("SELECT count(*) AS n FROM attempts WHERE state IN ('dispatching', 'running')")[0]!.n;
  }

  private log(kind: string, about: Partial<Wanted> & { detail?: string }) {
    this.sql(
      "INSERT INTO decisions (at, kind, package, stream, branch, sha, epoch, reason, signal, detail) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      this.deps.now(), kind, about.package ?? null, about.stream ?? null, about.branch ?? null, about.sha ?? null,
      about.epoch ?? null, about.reason ?? null, about.signal ?? null, about.detail ?? null,
    );
  }
  /** Tell the dashboard. A failure to draw it must not stop the scheduler. */
  private changed() {
    try {
      this.deps.changed?.();
    } catch (e) {
      console.error("could not publish to the dashboard:", errorText(e));
    }
  }
  private exclusive<T>(work: () => Promise<T>): Promise<T> {
    const result = this.lock.then(work);
    this.lock = result.catch(() => {});
    return result;
  }

  // ---- The clock ----

  /** Do everything that is due. One failing step does not stop the others. */
  tick(): Promise<void> {
    return this.exclusive(async () => {
      // A step returns false when nothing was due; then its last problem still stands.
      const steps: [string, () => Promise<void | false>][] = [
        ["config", () => this.ifDue("config", DAY, () => this.daily())],
        ["feed", () => this.ifDue("feed", FEED_EVERY, () => this.checkFeeds())],
        ["sweep", () => this.sweepStep()],
        ["follow", () => this.followAttempts()],
        ["dispatch", () => this.dispatchQueue()],
      ];
      const problems = this.get<Record<string, { at: number; message: string }>>("problems") ?? {};
      for (const [name, step] of steps) {
        try {
          if ((await step()) !== false) delete problems[name];
        } catch (e) {
          problems[name] = { at: this.deps.now(), message: errorText(e) };
        }
        this.put("problems", problems);
        this.changed();
      }
    });
  }

  /** The next time tick() has something to do. */
  nextDue(): number {
    const now = this.deps.now();
    const due = [this.get<number>("next_config") ?? 0, this.get<number>("next_feed") ?? 0, this.get<number>("next_sweep") ?? 0];
    const check = this.sql("SELECT min(next_check) AS t FROM attempts WHERE next_check IS NOT NULL")[0]!.t;
    if (check !== null) due.push(check);
    if (this.nextToDispatch()) due.push(this.get<{ until: number }>("dispatch_hold")?.until ?? 0);
    return Math.max(now, Math.min(...due));
  }

  private async ifDue(name: string, every: number, work: () => Promise<void>): Promise<void | false> {
    if ((this.get<number>(`next_${name}`) ?? 0) > this.deps.now()) return false;
    this.put(`next_${name}`, this.deps.now() + Math.min(every, HOUR)); // first: a failure waits too
    await work();
    this.put(`next_${name}`, this.deps.now() + every);
  }

  private async text(url: string): Promise<string> {
    // no-store: the feed is served with a year's s-maxage, which must not be cached on this side.
    const res = await this.deps.fetch(url, { cache: "no-store", signal: AbortSignal.timeout(30 * SECOND) });
    if (!res.ok) throw new Error(`${url} answered ${res.status}`);
    return res.text();
  }

  // ---- What to watch ----

  private async daily() {
    const now = this.deps.now();
    this.prune(now);
    const versions = parseVersions(await this.text(CONFIG_URL));
    if (!versions) throw new Error("no release_version and devel_version in config.yaml");
    // Only shown: a new release changes what gets built, so a person applies it (see README).
    this.put("published_versions", versions);
  }

  /** Bound what is stored, by age and by count. The keys that prevent repeated builds have their own rule. */
  private prune(now: number) {
    const keep = (table: string, rows: number, at: string, where = "1") => {
      this.sql(`DELETE FROM ${table} WHERE ${where} AND (${at} < ? OR rowid NOT IN (SELECT rowid FROM ${table} WHERE ${where} ORDER BY ${at} DESC LIMIT ?))`, now - KEEP, rows);
    };
    keep("decisions", KEEP_ROWS.decisions, "at");
    keep("commits", KEEP_ROWS.commits, "first_at");
    keep("attempts", KEEP_ROWS.attempts, "queued_at", "state IN ('finished', 'superseded')");
    // Jobs go with their attempt. One whose run was never ours is kept for two days, in case the run's own event is late.
    const orphan = "run_id NOT IN (SELECT run_id FROM attempts WHERE run_id IS NOT NULL)";
    this.sql(`DELETE FROM jobs WHERE ${orphan} AND seen_at < ?`, now - 2 * DAY);
    keep("jobs", KEEP_ROWS.jobs, "seen_at", orphan);
    // A key of an earlier epoch can never be wanted again: epochs only go up.
    for (const stream of STREAMS) this.sql("DELETE FROM build_keys WHERE branch = ? AND epoch < ?", this.branch(stream), this.settings.epoch[stream]);
    this.sql("DELETE FROM build_keys WHERE branch NOT IN (?, ?) AND at < ?", this.branch("devel"), this.branch("release"), now - 90 * DAY);
  }

  private async refreshManifest() {
    const names = new Map<string, { devel: number; release: number }>();
    for (const stream of STREAMS) {
      const listed = parseManifest(await this.text(manifestUrl(this.branch(stream))));
      // The manifest has about 2,500 packages; a short one is a broken read, not a mass removal.
      if (listed.length < 1000) throw new Error(`the ${stream} manifest lists only ${listed.length} packages; kept the old list`);
      for (const p of listed) names.set(p, { devel: 0, release: 0, ...names.get(p), [stream]: 1 });
    }
    const known = new Map(this.sql("SELECT * FROM packages").map((r) => [r.package as string, r]));
    for (const [p, s] of names) {
      const row = known.get(p);
      if (row?.devel !== s.devel || row?.release !== s.release) this.sql("INSERT OR REPLACE INTO packages VALUES (?, ?, ?)", p, s.devel, s.release);
    }
    for (const p of known.keys()) if (!names.has(p)) this.sql("DELETE FROM packages WHERE package = ?", p);
    this.sql(`DELETE FROM heads WHERE package NOT IN (SELECT package FROM packages) AND package NOT IN (SELECT package FROM attempts WHERE state NOT IN ('finished', 'superseded'))`);
  }

  private async branchHeads(pkg: string): Promise<Map<string, string>> {
    const res = await this.deps.fetch(`${GIT}/${pkg}/info/refs?service=git-upload-pack`, {
      headers: { "user-agent": `bioc-scheduler (+https://github.com/${REPO})` },
      signal: AbortSignal.timeout(20 * SECOND),
    });
    if (!res.ok) throw new Error(`git.bioconductor.org answered ${res.status} for ${pkg}`);
    const type = res.headers.get("content-type");
    if (type !== "application/x-git-upload-pack-advertisement") throw new Error(`git.bioconductor.org answered with ${type?.slice(0, 60) ?? "no content type"} for ${pkg}`);
    return parseBranchHeads(await res.arrayBuffer());
  }

  // ---- The two signals ----

  private async checkFeeds() {
    const failures: string[] = [];
    for (const stream of STREAMS) {
      try {
        await this.checkFeed(stream);
      } catch (e) {
        failures.push(errorText(e));
      }
    }
    if (failures.length) throw new Error(failures.join("; "));
  }

  private async checkFeed(stream: Stream) {
    const branch = this.branch(stream);
    const last = this.get<{ etag: string | null }>(`feed_${stream}`);
    const res = await this.deps.fetch(FEEDS[stream], {
      cache: "no-store",
      headers: last?.etag ? { "if-none-match": last.etag } : {},
      signal: AbortSignal.timeout(30 * SECOND),
    });
    if (res.status === 304) {
      this.put(`feed_${stream}`, { ...last, checked_at: this.deps.now() });
      return;
    }
    if (!res.ok) throw new Error(`the ${stream} feed answered ${res.status}`);
    const items = parseFeed(await res.text());
    const now = this.deps.now();
    if (!items.length) throw new Error(`the ${stream} feed is empty`);

    // Commits another signal found first, now in the feed.
    const waiting = new Map(this.sql("SELECT id, package, sha FROM commits WHERE branch = ? AND feed_at IS NULL", branch).map((r) => [`${r.package} ${r.sha}`, r.id as number]));
    const newest = new Map<string, (typeof items)[number]>();
    for (const item of items) {
      if (!newest.has(item.package)) newest.set(item.package, item);
      const id = waiting.get(`${item.package} ${item.sha}`);
      if (id !== undefined) this.sql("UPDATE commits SET feed_at = ?, committed_at = ?, subject = ? WHERE id = ?", now, item.committedAt, item.subject, id);
    }

    // The feed is a hint: a commit it names that is neither known nor the known head is looked up.
    // The entry agrees with git only if git says so in that lookup. Comparing with the stored head
    // says less, because that head can be older than the entry, so it is counted apart.
    const tries = this.get<Record<string, number>>(`feed_tries_${stream}`) ?? {};
    const cached = { compared: 0, equal: 0 };
    const hints = [];
    for (const item of newest.values()) {
      const head = this.sql(
        `SELECT h.sha FROM heads h JOIN packages p USING (package) WHERE h.package = ? AND h.branch = ? AND p.${stream} = 1`, item.package, branch)[0];
      if (!head) continue; // not a software package, or no baseline until the sweep reaches it
      if (head.sha !== item.sha && !this.sql("SELECT 1 FROM commits WHERE package = ? AND branch = ? AND sha = ?", item.package, branch, item.sha).length) {
        hints.push(item);
        continue;
      }
      cached.compared++;
      if (head.sha === item.sha) cached.equal++;
    }
    // Those that failed before go last, and after a few checks are left to the sweep.
    const tried = (item: { package: string; sha: string }) => tries[`${item.package} ${item.sha}`] ?? 0;
    const open = hints.filter((item) => tried(item) < FEED_TRIES).sort((a, b) => tried(a) - tried(b));
    const failed = new Map<string, string>();
    const confirmed = this.get<{ asked: number; equal: number }>(`feed_confirmed_${stream}`) ?? { asked: 0, equal: 0 };
    await pool(open.slice(0, FEED_CONFIRMS), GIT_CONCURRENCY, async (item) => {
      let head: string | undefined;
      try {
        head = (await this.branchHeads(item.package)).get(branch);
      } catch (e) {
        failed.set(`${item.package} ${item.sha}`, errorText(e)); // looked up again next time
        return;
      }
      confirmed.asked++;
      if (head === item.sha) confirmed.equal++;
      this.noteCommit(item.package, stream, branch, item.sha, "feed", { isHead: head === item.sha, inFeed: true });
      this.sql("UPDATE commits SET committed_at = ?, subject = ? WHERE package = ? AND branch = ? AND sha = ?", item.committedAt, item.subject, item.package, branch, item.sha);
      if (head) this.observeHead(item.package, stream, head, "feed");
    });
    this.put(`feed_confirmed_${stream}`, confirmed);
    this.put(`feed_tries_${stream}`, Object.fromEntries(hints.map((item) => {
      const key = `${item.package} ${item.sha}`;
      return [key, tried(item) + (failed.has(key) ? 1 : 0)] as const;
    }).filter(([, n]) => n)));
    this.put(`feed_${stream}`, {
      // Without the etag the next check reads the whole feed again and picks up what is left.
      etag: open.length > FEED_CONFIRMS || failed.size ? null : res.headers.get("etag"),
      checked_at: now, changed_at: now, cached,
    });
    for (const message of failed.values()) throw new Error(message);
  }

  /**
   * One batch of the sweep. A batch that mostly fails is the server's trouble: it is tried again
   * after a pause, a few times, then left for later so that it cannot keep the sweep from the rest.
   * What failed gets one more pass at the end. What fails there too was not covered, and is shown.
   */
  private async sweepStep(): Promise<void | false> {
    const now = this.deps.now();
    if ((this.get<number>("next_sweep") ?? 0) > now) return false;
    this.put("next_sweep", now + 2 * MINUTE); // if this step fails or is cut off
    interface Sweep {
      started_at: number;
      /** Last package of the first pass; null once that is over. */
      after: string | null;
      /** Packages git answered for. */
      checked: number;
      total: number;
      found: number;
      missing: number;
      /** Failed in the first pass, still to be tried again. */
      deferred: string[];
      /** Failed again. */
      unread: string[];
      /** Failed batches since the last good one. */
      failures: number;
    }
    let sweep = this.get<Sweep>("sweep");
    if (!sweep) {
      await this.refreshManifest();
      const total = this.sql("SELECT count(*) AS n FROM packages")[0]!.n;
      sweep = { started_at: now, after: "", checked: 0, total, found: 0, missing: 0, deferred: [], unread: [], failures: 0 };
    }
    const first = sweep.after !== null;
    const batch = first
      ? this.sql("SELECT * FROM packages WHERE package > ? ORDER BY package LIMIT ?", sweep.after, SWEEP_BATCH)
      : sweep.deferred.slice(0, SWEEP_BATCH).flatMap((p) => this.sql("SELECT * FROM packages WHERE package = ?", p));
    const failed: string[] = [];
    let found = 0;
    let missing = 0;
    let problem = "";
    await pool(batch, GIT_CONCURRENCY, async (row) => {
      try {
        const heads = await this.branchHeads(row.package);
        for (const stream of STREAMS) {
          const sha = row[stream] ? heads.get(this.branch(stream)) : undefined;
          if (sha && this.observeHead(row.package, stream, sha, "sweep")) found++;
        }
      } catch (e) {
        if (e instanceof NoSuchRepository) missing++;
        else {
          failed.push(row.package);
          problem ||= errorText(e);
        }
      }
    });
    const bad = failed.length > batch.length / 2;
    if (bad && first && sweep.failures + 1 < SWEEP_TRIES) {
      this.put("sweep", { ...sweep, failures: sweep.failures + 1 });
      this.put("next_sweep", now + 10 * MINUTE);
      throw new Error(`git.bioconductor.org failed for ${failed.length} of ${batch.length} packages (${problem}); the sweep tries them again in 10 minutes`);
    }
    sweep = {
      ...sweep, checked: sweep.checked + batch.length - failed.length, found: sweep.found + found, missing: sweep.missing + missing,
      failures: bad ? sweep.failures + 1 : 0,
    };
    if (first) {
      sweep.deferred = [...sweep.deferred, ...failed];
      sweep.after = batch.length === SWEEP_BATCH ? batch.at(-1)!.package : null;
    } else {
      // Still failing at the end: the rest would fail as well, and the next sweep asks again.
      const rest = sweep.deferred.slice(SWEEP_BATCH);
      sweep.unread = [...sweep.unread, ...failed, ...(bad ? rest : [])];
      sweep.deferred = bad ? [] : rest;
    }
    if (sweep.after !== null || sweep.deferred.length) {
      this.put("sweep", sweep);
      this.put("next_sweep", this.deps.now() + (bad ? 2 * MINUTE : SWEEP_PAUSE));
      if (bad) throw new Error(`git.bioconductor.org failed for ${failed.length} of ${batch.length} packages (${problem}); the sweep goes on without them and returns to them at the end`);
    } else {
      const { deferred, after, failures, ...result } = sweep;
      this.put("last_sweep", { ...result, finished_at: this.deps.now() });
      this.sql("DELETE FROM kv WHERE key = 'sweep'");
      this.put("next_sweep", Math.max(sweep.started_at + SWEEP_EVERY, this.deps.now() + HOUR));
      // Read the feeds in full next time, to compare them with the heads just seen.
      for (const s of STREAMS) this.put(`feed_${s}`, { ...this.get<object>(`feed_${s}`), etag: null });
    }
  }

  // ---- Decisions ----

  /** Record a commit, or what is new about a known one: each signal's first time and the first signal stay. */
  private noteCommit(pkg: string, stream: Stream, branch: string, sha: string, signal: Signal, is: { isHead: boolean; inFeed: boolean }) {
    const now = this.deps.now();
    this.sql(
      `INSERT INTO commits (package, stream, branch, sha, first_signal, first_at, feed_at, sweep_at, is_head)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (package, branch, sha) DO UPDATE SET is_head = max(is_head, excluded.is_head),
         feed_at = coalesce(feed_at, excluded.feed_at), sweep_at = coalesce(sweep_at, excluded.sweep_at)`,
      pkg, stream, branch, sha, signal, now, is.inFeed ? now : null, signal === "sweep" ? now : null, is.isHead ? 1 : 0,
    );
  }

  /** Git says this is the branch head now. Returns whether the head moved. */
  private observeHead(pkg: string, stream: Stream, sha: string, signal: Signal): boolean {
    const now = this.deps.now();
    const branch = this.branch(stream);
    const head = this.sql("SELECT sha FROM heads WHERE package = ? AND branch = ?", pkg, branch)[0];
    if (!head) {
      this.sql("INSERT INTO heads VALUES (?, ?, ?, ?, ?, ?)", pkg, branch, sha, now, sha, this.settings.epoch[stream]);
      return false;
    }
    const moved = head.sha !== sha;
    if (moved) {
      this.sql("UPDATE heads SET sha = ?, seen_at = ? WHERE package = ? AND branch = ?", sha, now, pkg, branch);
      // Not "in the feed": this may have come up while looking up another commit the feed named.
      this.noteCommit(pkg, stream, branch, sha, signal, { isHead: true, inFeed: false });
    } else if (signal === "sweep") {
      this.sql("UPDATE commits SET sweep_at = ? WHERE package = ? AND branch = ? AND sha = ? AND sweep_at IS NULL", now, pkg, branch, sha);
    }
    this.evaluate(pkg, stream, signal);
    return moved;
  }

  /** Apply the rule to one package: record the key as acted on, drop what it replaces, and want a build. */
  private evaluate(pkg: string, stream: Stream, signal?: Signal) {
    const settings = this.settings;
    const branch = this.branch(stream, settings);
    const head = this.sql("SELECT * FROM heads WHERE package = ? AND branch = ?", pkg, branch)[0];
    if (!head) return;
    const epoch = settings.epoch[stream];
    const reason = whyBuild({ sha: head.sha, epoch }, { sha: head.last_sha, epoch: head.last_epoch });
    if (!reason) return;
    this.sql("UPDATE heads SET last_sha = ?, last_epoch = ? WHERE package = ? AND branch = ?", head.sha, epoch, pkg, branch);
    const dropped = this.supersedeStale(pkg, stream);
    const about: Wanted = { package: pkg, stream, branch, sha: head.sha, epoch, reason, ...(signal && { signal }) };
    if (settings.mode === "dry-run" || !this.buildList.has(pkg)) {
      // Recorded only if live mode would build it: not a key that was built before, nor one already recorded.
      const built = this.sql("SELECT 1 FROM build_keys WHERE package = ? AND branch = ? AND sha = ? AND epoch = ? AND claim = 'auto'", pkg, branch, head.sha, epoch).length;
      if (!built && this.claim(about, "would")) this.log("would-build", about);
      return;
    }
    const claimed = this.claim(about, "auto");
    // A build asked for by hand and not yet started follows the head: it was for "the current commit".
    if (dropped.some((a) => a.reason === "manual")) this.enqueue({ ...about, reason: "manual" }, claimed ? "auto" : null);
    else if (claimed) this.enqueue(about, "auto");
    else {
      // The head went back to a commit that was tried before. Only a retry it never got is left to do.
      const last = this.sql(
        "SELECT * FROM attempts WHERE package = ? AND branch = ? AND sha = ? AND epoch = ? AND state = 'finished' ORDER BY queued_at DESC LIMIT 1", pkg, branch, head.sha, epoch)[0] as Attempt | undefined;
      if (last?.verdict === "infrastructure" || last?.verdict === "dispatch-error") this.retryOnce(last);
    }
  }

  /** Take the only automatic build (or retry, or would-build record) there is for a key. False if it is gone. */
  private claim(key: Pick<Attempt, "package" | "branch" | "sha" | "epoch">, claim: Claim | "would"): boolean {
    return this.sql("INSERT INTO build_keys VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING RETURNING claim",
      key.package, key.branch, key.sha, key.epoch, claim, this.deps.now()).length === 1;
  }

  private enqueue(about: Wanted, claim: Claim | null, retryOf: string | null = null): string {
    // Also the build's correlation id: it comes back in brackets at the end of the run's title.
    const id = `${about.package}-${about.sha.slice(0, 8)}-${crypto.randomUUID().slice(0, 8)}`;
    this.sql(
      "INSERT INTO attempts (id, package, stream, branch, sha, epoch, reason, claim, retry_of, state, queued_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?)",
      id, about.package, about.stream, about.branch, about.sha, about.epoch, about.reason, claim, retryOf, this.deps.now(),
    );
    this.log("queued", { ...about, detail: id });
    return id;
  }

  /** Why an attempt is no longer what is wanted, going by the settings and the head git last reported. */
  private stale(att: Attempt): string | null {
    const settings = this.settings;
    const branch = this.branch(att.stream, settings);
    if (att.branch !== branch) return `the ${att.stream} branch is now ${branch}`;
    if (!this.buildList.has(att.package)) return "no longer on the build list";
    const head = this.sql("SELECT sha FROM heads WHERE package = ? AND branch = ?", att.package, branch)[0]?.sha as string | undefined;
    if (head !== att.sha) return head ? `the branch is now at ${head.slice(0, 8)}` : "the branch head is not known";
    if (att.epoch !== settings.epoch[att.stream]) return `the epoch is now ${settings.epoch[att.stream]}`;
    return null;
  }

  /** Drop the queued attempts of a package that are no longer what is wanted. */
  private supersedeStale(pkg: string, stream: Stream): Attempt[] {
    return (this.sql("SELECT * FROM attempts WHERE package = ? AND stream = ? AND state = 'queued'", pkg, stream) as unknown as Attempt[]).filter((att) => {
      const why = this.stale(att);
      if (why) this.supersede(att, why);
      return why;
    });
  }

  private supersede(old: Attempt, detail: string) {
    this.sql("UPDATE attempts SET state = 'superseded', next_check = NULL WHERE id = ?", old.id);
    // It never started, so its key may be wanted again later.
    if (old.claim) this.sql("DELETE FROM build_keys WHERE package = ? AND branch = ? AND sha = ? AND epoch = ? AND claim = ?", old.package, old.branch, old.sha, old.epoch, old.claim);
    this.log("superseded", { ...old, detail });
  }

  // ---- Dispatch ----

  /**
   * The next queued attempt that may start now. One run at a time per package and stream; and a key
   * under review waits for a person, because a run for it may exist.
   */
  private nextToDispatch(): Attempt | null {
    const { mode, paused, max_active } = this.settings;
    if (mode !== "live" || this.listProblem || !this.deps.githubToken || this.activeCount() >= max_active) return null;
    return (this.sql(
      `SELECT * FROM attempts q WHERE state = 'queued' ${paused ? "AND reason = 'manual'" : ""}
         AND NOT EXISTS (SELECT 1 FROM attempts a WHERE a.package = q.package AND a.stream = q.stream
           AND (a.state IN ('dispatching', 'running') OR (a.state = 'review' AND a.sha = q.sha AND a.epoch = q.epoch)))
       ORDER BY reason <> 'manual', queued_at LIMIT 1`)[0] as Attempt) ?? null;
  }

  private async dispatchQueue() {
    if ((this.get<{ until: number }>("dispatch_hold")?.until ?? 0) > this.deps.now()) return;
    // Settings are read again for every dispatch: "dry-run" must stop the rest of the queue.
    for (let next = this.nextToDispatch(); next; next = this.nextToDispatch()) {
      // Checked here once more, with nothing awaited before the request leaves.
      const why = this.stale(next);
      if (why) this.supersede(next, why);
      else if (!(await this.dispatch(next))) return;
    }
  }

  /**
   * Start one run. The row says "dispatching" before the request leaves, so whatever happens
   * next (a timeout, an eviction), the only way on is to look for the run by its id.
   */
  private async dispatch(att: Attempt): Promise<boolean> {
    const now = this.deps.now();
    this.sql("UPDATE attempts SET state = 'dispatching', dispatched_at = ?, next_check = ? WHERE id = ? AND state = 'queued'", now, now + MINUTE, att.id);
    this.changed();
    let res: Response;
    let body: any;
    try {
      res = await this.github(`/workflows/${WORKFLOW}/dispatches`, {
        method: "POST",
        body: JSON.stringify({ ref: REF, inputs: { repository: `${GIT}/${att.package}`, ref: att.sha, branch: att.branch, run_id: att.id } }),
      }, DISPATCH_TIMEOUT);
      body = await res.json().catch(() => null);
    } catch {
      return true; // no answer: it may have started; reconcile() finds out
    }
    if (res.ok) {
      this.sql("DELETE FROM kv WHERE key = 'dispatch_hold'");
      this.log("dispatched", { ...att, detail: att.id });
      // The answer names the run. Without that (an older API's 204), reconcile() finds it.
      if (Number.isSafeInteger(body?.workflow_run_id)) this.adopt(att.id, body.workflow_run_id);
      return true;
    }
    if (res.status >= 500 || res.status === 408) return true;
    // GitHub refused, so nothing started.
    const detail = `GitHub refused the dispatch: ${res.status} ${String(body?.message ?? "").slice(0, 150)}`.trim();
    if ([401, 403, 404, 429].includes(res.status)) {
      // The credential or a rate limit, not this build: keep the queue as it is and wait.
      this.sql("UPDATE attempts SET state = 'queued', dispatched_at = NULL, next_check = NULL WHERE id = ? AND state = 'dispatching'", att.id);
      this.put("dispatch_hold", { until: this.deps.now() + 10 * MINUTE, message: detail });
      return false;
    }
    this.dispatchFailed(att.id, detail);
    return true;
  }

  /** No run started. `retry`: false when a person has decided what happens next. */
  private dispatchFailed(id: string, detail: string, retry = true) {
    this.sql("UPDATE attempts SET state = 'finished', finished_at = ?, settled = 1, verdict = 'dispatch-error', detail = ?, next_check = NULL WHERE id = ?", this.deps.now(), detail, id);
    const att = this.attempt(id)!;
    this.log("dispatch-error", { ...att, detail });
    if (retry) this.retryOnce(att);
  }

  /** After an infrastructure failure: one more attempt for the key, unless something else is wanted by now. */
  private retryOnce(att: Attempt) {
    if (this.stale(att)) return;
    if (this.sql("SELECT 1 FROM attempts WHERE package = ? AND stream = ? AND state IN ('queued', 'dispatching', 'running')", att.package, att.stream).length) return;
    const { package: pkg, stream, branch, sha, epoch } = att;
    if (this.claim(att, "retry")) this.enqueue({ package: pkg, stream, branch, sha, epoch, reason: "retry" }, "retry", att.id);
  }

  // ---- Following runs ----

  private github(path: string, init: RequestInit = {}, timeout = 20 * SECOND): Promise<Response> {
    return this.deps.fetch(`${API}${path}`, {
      ...init,
      headers: {
        accept: "application/vnd.github+json",
        // From this version on, a dispatch answers with the id of the run it started.
        "x-github-api-version": "2026-03-10",
        "user-agent": "bioc-scheduler",
        ...(this.deps.githubToken && { authorization: `Bearer ${this.deps.githubToken}` }),
      },
      signal: AbortSignal.timeout(timeout),
    });
  }
  private async githubJson(path: string): Promise<any> {
    const res = await this.github(path);
    if (!res.ok) throw new Error(`GitHub answered ${res.status} for ${path.split("?")[0]}`);
    return res.json();
  }

  /** A workflow_run event, or the same object from the REST API. */
  onRun(run: GithubRun) {
    let att = this.sql("SELECT * FROM attempts WHERE run_id = ?", run.id)[0] as Attempt | undefined;
    if (!att) {
      // Not known by its number: ours only if it is a run we could have started, for an attempt that waits for one.
      const id = isDispatchedBuild(run) && correlationId(run);
      att = (id && this.attempt(id)) || undefined;
      if (!att || !this.adopt(att.id, run.id)) return;
    }
    this.applyRun(att.id, run);
    this.changed();
  }

  /** The run of a dispatch is known. False if the attempt is not waiting for one. */
  private adopt(id: string, runId: number): boolean {
    return this.sql(
      `UPDATE attempts SET state = 'running', run_id = ?, run_attempt = 1, run_status = 'queued', detail = NULL, next_check = ?
       WHERE id = ? AND state IN ('dispatching', 'review') AND run_id IS NULL RETURNING id`,
      runId, this.deps.now() + FOLLOW_EVERY, id).length === 1;
  }

  private applyRun(id: string, run: GithubRun) {
    const att = this.attempt(id)!;
    const known = { run_attempt: att.run_attempt!, status: att.run_status! };
    if (!isNewer(run, known)) return;
    const now = this.deps.now();
    if (statusRank(run.status) < 2) {
      // Re-run by a person: a retry that has not started would only repeat it.
      for (const retry of this.sql("SELECT * FROM attempts WHERE retry_of = ? AND state = 'queued'", id) as unknown as Attempt[]) {
        this.supersede(retry, "the first run was re-run on GitHub");
      }
      this.sql(
        `UPDATE attempts SET state = 'running', run_attempt = ?, run_status = ?, started_at = ?, finished_at = NULL, conclusion = NULL,
           verdict = NULL, settled = 0, delivery = NULL, delivered_at = NULL, next_check = ? WHERE id = ?`,
        run.run_attempt, run.status, ms(run.run_started_at) ?? ms(run.created_at), now + FOLLOW_EVERY, id);
    } else {
      this.sql(
        `UPDATE attempts SET state = 'finished', run_attempt = ?, run_status = 'completed', started_at = ?, finished_at = ?, conclusion = ?,
           verdict = NULL, settled = 0, delivery = 'pending', delivered_at = NULL, next_check = ? WHERE id = ?`,
        run.run_attempt, ms(run.run_started_at) ?? ms(run.created_at), ms(run.updated_at) ?? now, run.conclusion, now + SETTLE_AFTER, id);
    }
  }

  /** A workflow_job event, or the same object from the REST API while the run goes on. */
  onJob(job: GithubJob) {
    const known = this.sql("SELECT run_attempt, status FROM jobs WHERE job_id = ?", job.id)[0] as { run_attempt: number; status: string } | undefined;
    if (!isNewer(job, known ?? null)) return;
    this.storeJob(job);
    this.sql("UPDATE attempts SET next_check = ? WHERE run_id = ? AND state = 'running'", this.deps.now() + FOLLOW_EVERY, job.run_id);
    this.changed();
  }

  private storeJob(job: GithubJob) {
    this.sql(
      "INSERT OR REPLACE INTO jobs VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      job.id, job.run_id, job.run_attempt, job.name.slice(0, 200), job.status, job.conclusion, ms(job.started_at), ms(job.completed_at),
      isLost(job) ? 1 : 0, jobVerdict(job), this.deps.now());
  }

  private async followAttempts() {
    let failure: unknown;
    // Ten a tick keeps an unauthenticated scheduler inside GitHub's 60 requests an hour.
    for (const { id } of this.sql("SELECT id FROM attempts WHERE next_check <= ? ORDER BY next_check LIMIT 10", this.deps.now())) {
      const now = this.deps.now();
      const att = this.attempt(id)!; // a webhook may have moved it while the last one was checked
      // First, so that a failure waits; the branches below set the time that applies on success.
      this.sql("UPDATE attempts SET next_check = ? WHERE id = ?", now + (att.state === "dispatching" ? MINUTE : FOLLOW_EVERY), att.id);
      try {
        if (att.state === "dispatching") await this.reconcile(att);
        else if (att.state === "review") await this.search(att);
        else if (att.state === "running") await this.refresh(att);
        else if (att.state === "finished" && !att.settled) await this.settle(att);
        else if (att.state === "finished") await this.checkReceipt(att);
        else this.sql("UPDATE attempts SET next_check = NULL WHERE id = ?", att.id);
      } catch (e) {
        failure = e;
      }
    }
    if (failure) throw failure;
  }

  /**
   * A dispatch without an answer: look for its run. Not finding one proves nothing, because GitHub can
   * list a run late, so after the grace period a person decides. It is never sent again by itself.
   */
  private async reconcile(att: Attempt) {
    let trouble = "";
    try {
      if (await this.search(att)) return;
    } catch (e) {
      trouble = `; ${errorText(e)}`;
    }
    if (this.attempt(att.id)!.state !== "dispatching") return; // a webhook got here first
    if (this.deps.now() - att.dispatched_at! < DISPATCH_GRACE) {
      if (trouble) throw new Error(trouble.slice(2));
      return;
    }
    const detail = `no answer to the dispatch and no run found in ${DISPATCH_GRACE / MINUTE} minutes${trouble}`;
    this.sql("UPDATE attempts SET state = 'review', detail = ?, next_check = ? WHERE id = ?", detail, this.deps.now() + FOLLOW_EVERY, att.id);
    this.log("needs-review", { ...att, detail: `${detail} (${att.id})` });
  }

  /** Look for an attempt's run among those dispatched on main since then. Goes on for a day in review. */
  private async search(att: Attempt): Promise<boolean> {
    if (this.deps.now() - att.dispatched_at! > DAY) this.sql("UPDATE attempts SET next_check = NULL WHERE id = ? AND state = 'review'", att.id);
    // Two minutes early, in case GitHub's clock is behind.
    const since = new Date(att.dispatched_at! - 2 * MINUTE).toISOString().replace(/\.\d+/, "");
    const query = `event=workflow_dispatch&branch=${REF}&created=${encodeURIComponent(`>=${since}`)}&per_page=100`;
    for (let page = 1; page <= SEARCH_PAGES; page++) {
      const { workflow_runs: runs } = (await this.githubJson(`/workflows/${WORKFLOW}/runs?${query}&page=${page}`)) as { workflow_runs: GithubRun[] };
      const run = runs.find((r) => isDispatchedBuild(r) && correlationId(r) === att.id);
      if (run) {
        this.onRun(run);
        return true;
      }
      if (runs.length < 100) break;
    }
    return false;
  }

  /** No news of a run for a while: ask, in case webhooks were missed. */
  private async refresh(att: Attempt) {
    const res = await this.github(`/runs/${att.run_id}`);
    if (res.status === 404) {
      // Deleted by a person: nothing left to follow, and it must not hold its slot forever.
      this.sql("UPDATE attempts SET state = 'finished', finished_at = ?, settled = 1, verdict = 'failed', detail = 'the run was deleted on GitHub', next_check = NULL WHERE id = ?", this.deps.now(), att.id);
      return;
    }
    if (!res.ok) throw new Error(`GitHub answered ${res.status} for run ${att.run_id}`);
    const run = (await res.json()) as GithubRun;
    for (const job of await this.listJobs(run.id, run.run_attempt)) this.onJob(job);
    this.onRun(run);
  }

  /**
   * Every job of one attempt of a run. After "re-run failed jobs" GitHub lists the jobs that were not
   * repeated under the new attempt as well, so this is the whole picture.
   */
  private async listJobs(runId: number, attempt: number): Promise<GithubJob[]> {
    const all: GithubJob[] = [];
    for (let page = 1; page <= 10; page++) {
      const { jobs, total_count } = (await this.githubJson(`/runs/${runId}/attempts/${attempt}/jobs?per_page=100&page=${page}`)) as { jobs: GithubJob[]; total_count: number };
      all.push(...jobs);
      if (all.length >= total_count) return all;
      if (!jobs.length) break;
    }
    throw new Error(`GitHub's job list for run ${runId} is incomplete`);
  }

  /** A run ended: judge it by the full list of its jobs. Job events alone may be missing one that matters. */
  private async settle(att: Attempt) {
    let jobs: GithubJob[];
    try {
      jobs = await this.listJobs(att.run_id!, att.run_attempt!);
      if (jobs.some((j) => j.status !== "completed")) throw new Error(`GitHub still lists unfinished jobs for run ${att.run_id}`);
    } catch (e) {
      if (this.deps.now() - att.finished_at! < SETTLE_BY) throw e; // asked again in ten minutes
      this.sql("UPDATE attempts SET settled = 1, verdict = 'failed', detail = ?, next_check = NULL WHERE id = ? AND state = 'finished' AND run_attempt = ?",
        `not judged: ${errorText(e)}`, att.id, att.run_attempt);
      return;
    }
    const current = this.attempt(att.id)!;
    if (current.state !== "finished" || current.run_attempt !== att.run_attempt) return; // re-run meanwhile
    for (const job of jobs) this.storeJob(job);
    const verdict = judgeRun(att.conclusion, this.jobs(att.run_id).filter((j) => j.run_attempt === att.run_attempt));
    this.sql("UPDATE attempts SET settled = 1, verdict = ?, next_check = ? WHERE id = ?", verdict, this.deps.now(), att.id);
    this.log("finished", { ...att, detail: `${verdict} (${att.id})` });
    if (verdict === "infrastructure") this.retryOnce(att);
  }

  /** Whether the registry has the build. This is only ever shown; nothing is decided from it. */
  private async checkReceipt(att: Attempt) {
    const res = await this.deps.fetch(`${REGISTRY}/${att.run_id}-${att.run_attempt}`, { cache: "no-store", signal: AbortSignal.timeout(20 * SECOND) });
    const status = res.ok ? ((await res.json().catch(() => null)) as { status?: string } | null)?.status : null;
    const missing = res.ok || res.status === 404 ? "the registry has no receipt" : `the registry answered ${res.status}`;
    const now = this.deps.now();
    const stored = status === "stored";
    const detail = stored ? null : status === "incomplete" ? "the registry has the record but not every file" : missing;
    this.sql(
      "UPDATE attempts SET delivery = ?, delivered_at = ?, detail = ?, next_check = ? WHERE id = ? AND state = 'finished' AND run_attempt = ?",
      stored ? "delivered" : now - att.finished_at! > DELIVERY_GRACE ? "undelivered" : "pending",
      stored ? now : null, detail, stored ? null : nextReceiptCheck(now, att.finished_at!), att.id, att.run_attempt);
  }

  // ---- What a person may do ----

  setSettings(change: { mode?: unknown; paused?: unknown; max_active?: unknown }): Settings {
    const next = this.settings;
    const said: string[] = [];
    if (change.mode !== undefined) {
      if (change.mode !== "dry-run" && change.mode !== "live") throw new Refused(400, 'mode is "dry-run" or "live"');
      if (change.mode === "live" && !this.deps.githubToken) throw new Refused(409, "live mode needs the secret GITHUB_DISPATCH_TOKEN");
      if (change.mode === "live" && this.listProblem) throw new Refused(409, this.listProblem);
      next.mode = change.mode;
      said.push(`mode ${change.mode}`);
    }
    if (change.paused !== undefined) {
      if (typeof change.paused !== "boolean") throw new Refused(400, "paused is true or false");
      next.paused = change.paused;
      said.push(change.paused ? "paused" : "resumed");
    }
    if (change.max_active !== undefined) {
      const n = change.max_active;
      if (typeof n !== "number" || !Number.isInteger(n) || n < 0 || n > 20) throw new Refused(400, "max_active is a whole number from 0 to 20");
      next.max_active = n;
      said.push(`at most ${n} active runs`);
    }
    if (!said.length) throw new Refused(400, "nothing to change");
    this.put("settings", next);
    this.log("setting", { detail: said.join(", ") });
    this.changed();
    return next;
  }

  /** After a Bioconductor release. The new release branch has no heads yet, so its first sweep records baselines. */
  setVersions(versions: { release?: unknown; devel?: unknown }): Promise<Settings> {
    const { release, devel } = versions;
    const valid = (x: unknown): x is string => typeof x === "string" && /^\d+\.\d+$/.test(x);
    if (!valid(release) || !valid(devel)) throw new Refused(400, 'send {"release": "3.24", "devel": "3.25"}');
    return this.exclusive(async () => {
      const next = { ...this.settings, versions: { devel, release } };
      this.put("settings", next);
      this.sql("DELETE FROM kv WHERE key IN ('sweep', 'feed_devel', 'feed_release')");
      this.sql("DELETE FROM heads WHERE branch NOT IN (?, ?)", this.branch("devel"), this.branch("release"));
      for (const { package: pkg, stream } of this.sql("SELECT DISTINCT package, stream FROM attempts WHERE state = 'queued'")) this.supersedeStale(pkg, stream);
      this.put("next_sweep", 0);
      this.log("setting", { detail: `release ${release}, devel ${devel}` });
      this.changed();
      return next;
    });
  }

  /**
   * On purpose, for a new R or image: every package of the stream is wanted again. In live mode the
   * caller has to send back how many builds that starts, which the refusal names.
   */
  bumpEpoch(stream: unknown, confirm?: unknown): Promise<Settings> {
    if (stream !== "devel" && stream !== "release") throw new Refused(400, "stream is devel or release");
    return this.exclusive(async () => {
      const next = this.settings;
      if (next.mode === "live") {
        const affected = this.sql(`SELECT p.package FROM packages p JOIN heads h ON h.package = p.package AND h.branch = ? WHERE p.${stream} = 1`, this.branch(stream))
          .filter((r) => this.buildList.has(r.package)).length;
        if (confirm !== affected) throw new Refused(409, `this starts ${affected} builds; to go ahead, send {"stream": "${stream}", "confirm": ${affected}}`);
      }
      next.epoch = { ...next.epoch, [stream]: next.epoch[stream] + 1 };
      this.put("settings", next);
      this.log("setting", { stream, epoch: next.epoch[stream], detail: `epoch ${next.epoch[stream]}` });
      for (const row of this.sql(`SELECT package FROM packages WHERE ${stream} = 1 ORDER BY package`)) this.evaluate(row.package, stream);
      this.changed();
      return next;
    });
  }

  /**
   * Build a package's current head whatever was tried before. In dry run this too is only recorded.
   * It replaces no queued work: an automatic build of the same commit is moved to the front instead.
   */
  buildNow(pkg: unknown, stream: unknown): Promise<{ sha: string; id: string | null }> {
    if (stream !== "devel" && stream !== "release") throw new Refused(400, "stream is devel or release");
    if (!isPackageName(pkg) || !this.buildList.has(pkg)) throw new Refused(403, "only packages in build-list.json can be built");
    return this.exclusive(async () => {
      let sha: string | undefined;
      try {
        sha = (await this.branchHeads(pkg)).get(this.branch(stream));
      } catch (e) {
        throw new Refused(502, errorText(e));
      }
      if (!sha) throw new Refused(404, `${pkg} has no branch ${this.branch(stream)}`);
      this.observeHead(pkg, stream, sha, "manual");
      const settings = this.settings;
      const about: Wanted = { package: pkg, stream, branch: this.branch(stream, settings), sha, epoch: settings.epoch[stream], reason: "manual", signal: "manual" };
      let id: string | null = null;
      if (settings.mode === "dry-run") this.log("would-build", about);
      else {
        const same = this.sql("SELECT id, state FROM attempts WHERE package = ? AND branch = ? AND sha = ? AND epoch = ? AND state IN ('queued', 'review') ORDER BY state DESC",
          pkg, about.branch, sha, about.epoch)[0];
        if (same?.state === "review") throw new Refused(409, `${same.id} may already be building this commit; resolve it first`);
        if (same) this.sql("UPDATE attempts SET reason = 'manual' WHERE id = ?", same.id);
        id = same?.id ?? this.enqueue(about, null);
      }
      this.changed();
      return { sha, id };
    });
  }

  /** Decide about a dispatch that got no answer and showed no run, after looking on GitHub. */
  resolveReview(id: unknown, action: unknown, runId: unknown): Promise<{ id: string; state: string; queued: string | null }> {
    if (typeof id !== "string" || (action !== "adopt" && action !== "resend" && action !== "close")) {
      throw new Refused(400, 'send {"id": "...", "action": "adopt", "run_id": 123}, or action "resend" or "close" if no run started');
    }
    return this.exclusive(async () => {
      const waiting = () => {
        const att = this.attempt(id);
        if (!att) throw new Refused(404, "no such build");
        if (att.state !== "review") throw new Refused(409, `${id} is ${att.state}, not waiting for review`);
        return att;
      };
      waiting();
      let queued: string | null = null;
      if (action === "adopt") {
        if (!Number.isSafeInteger(runId)) throw new Refused(400, "run_id is the number in the run's address on GitHub");
        let run: GithubRun;
        try {
          run = await this.githubJson(`/runs/${runId}`);
        } catch (e) {
          throw new Refused(502, errorText(e));
        }
        if (!isDispatchedBuild(run) || correlationId(run) !== id) throw new Refused(409, `run ${runId} is not the ${WORKFLOW} run of ${id} on ${REF}`);
        this.onRun(run);
      } else {
        const att = waiting();
        this.dispatchFailed(id, "a person found that no run started", false);
        const why = this.stale(att);
        if (action === "resend" && !why) {
          const { package: pkg, stream, branch, sha, epoch } = att;
          queued = this.enqueue({ package: pkg, stream, branch, sha, epoch, reason: "manual" }, null);
        }
      }
      this.log("resolved", { ...this.attempt(id)!, detail: `${action} (${id})` });
      this.changed();
      return { id, state: this.attempt(id)!.state, queued };
    });
  }

  // ---- What the dashboard and the API show ----

  private alerts(settings: Settings): string[] {
    const now = this.deps.now();
    const alerts: string[] = [];
    const published = this.get<Record<Stream, string>>("published_versions");
    if (published && STREAMS.some((s) => published[s] !== settings.versions[s])) {
      alerts.push(`bioconductor.org now says release ${published.release} and devel ${published.devel}; the scheduler still uses ${settings.versions.release} and ${settings.versions.devel}.`);
    }
    if (this.listProblem) alerts.push(this.listProblem);
    if (settings.mode === "live" && !this.deps.githubToken) alerts.push("Live mode, but there is no GitHub token: nothing can be dispatched.");
    const hold = this.get<{ until: number; message: string }>("dispatch_hold");
    if (hold && hold.until > now) alerts.push(`Dispatching waits: ${hold.message}`);
    const last = this.get<{ total: number; unread: string[] }>("last_sweep");
    if (last?.unread.length) {
      alerts.push(`The last sweep could not read ${last.unread.length} of ${last.total} packages, so their new commits may be missing: ${last.unread.slice(0, 5).join(", ")}${last.unread.length > 5 ? ", ..." : ""}.`);
    }
    for (const { message } of Object.values(this.get<Record<string, { message: string }>>("problems") ?? {})) alerts.push(message);
    return alerts;
  }

  /** Everything the dashboard shows, in sections; a live update sends the sections that changed. */
  snapshot() {
    const now = this.deps.now();
    const settings = this.settings;
    const midnight = new Date(now).setUTCHours(0, 0, 0, 0);
    const count = (query: string, ...args: Value[]) => this.sql(`SELECT count(*) AS n FROM ${query}`, ...args)[0]!.n as number;
    const sweep = this.get<Record<string, any>>("sweep");
    const last = this.get<Record<string, any>>("last_sweep");
    const attempts = (where: string) => this.sql(`SELECT * FROM attempts WHERE ${where}`) as unknown as Attempt[];
    const shown = (a: Attempt) => ({
      id: a.id, package: a.package, stream: a.stream, branch: a.branch, sha: a.sha, epoch: a.epoch, reason: a.reason,
      state: a.state, queued_at: a.queued_at, dispatched_at: a.dispatched_at, run_id: a.run_id, run_attempt: a.run_attempt,
      started_at: a.started_at, finished_at: a.finished_at, verdict: a.verdict, conclusion: a.conclusion, delivery: a.delivery, detail: a.detail,
    });
    const withCells = (a: Attempt) => ({ ...shown(a), cells: stageCells(this.jobs(a.run_id), a.state === "finished") });
    const active = attempts("state IN ('dispatching', 'running') ORDER BY dispatched_at");
    const reviewed = new Set(attempts("state = 'review'").map((a) => `${a.package} ${a.branch} ${a.sha} ${a.epoch}`));
    return {
      status: {
        mode: settings.mode, paused: settings.paused, max_active: settings.max_active,
        streams: STREAMS.map((s) => ({ stream: s, branch: this.branch(s, settings), version: settings.versions[s], epoch: settings.epoch[s] })),
        feed: STREAMS.map((s) => {
          const f = this.get<Record<string, number>>(`feed_${s}`);
          return { stream: s, checked_at: f?.checked_at ?? null, changed_at: f?.changed_at ?? null };
        }),
        feed_every: FEED_EVERY,
        sweep: sweep && { started_at: sweep.started_at, checked: sweep.checked, total: sweep.total, deferred: sweep.deferred.length },
        last_sweep: last && { started_at: last.started_at, finished_at: last.finished_at, checked: last.checked, total: last.total, found: last.found, missing: last.missing, unread: last.unread.length },
        next_sweep: this.get<number>("next_sweep"),
        watching: count("packages"), build_list: this.buildList.size,
        alerts: this.alerts(settings),
      },
      today: {
        since: midnight,
        commits: count("commits WHERE first_at >= ? AND is_head = 1", midnight),
        would_build: count("decisions WHERE kind = 'would-build' AND at >= ?", midnight),
        started: count("decisions WHERE kind = 'dispatched' AND at >= ?", midnight),
        passed: count("attempts WHERE finished_at >= ? AND verdict = 'passed'", midnight),
        failed: count("attempts WHERE finished_at >= ? AND verdict = 'failed'", midnight),
        infrastructure: count("attempts WHERE finished_at >= ? AND verdict IN ('infrastructure', 'dispatch-error')", midnight),
        undelivered: count("attempts WHERE finished_at >= ? AND delivery = 'undelivered'", midnight),
      },
      inflight: active.map(withCells),
      review: attempts("state = 'review' ORDER BY dispatched_at").map(shown),
      queue: attempts("state = 'queued' ORDER BY reason <> 'manual', queued_at LIMIT 100").map((a) => ({
        ...shown(a),
        waits_for: settings.mode === "dry-run" ? "dry run"
          : reviewed.has(`${a.package} ${a.branch} ${a.sha} ${a.epoch}`) ? "a person to review its first dispatch"
          : settings.paused && a.reason !== "manual" ? "paused"
          : active.some((b) => b.package === a.package && b.stream === a.stream) ? "this package's current run"
          : active.length >= settings.max_active ? "a free slot" : "its turn",
      })),
      queued: count("attempts WHERE state = 'queued'"),
      would_build: this.sql("SELECT * FROM decisions WHERE kind = 'would-build' ORDER BY at DESC, id DESC LIMIT 30"),
      recent: attempts("state = 'finished' ORDER BY finished_at DESC LIMIT 25").map(withCells),
      commits: this.sql("SELECT * FROM commits WHERE is_head = 1 ORDER BY first_at DESC, id DESC LIMIT 30"),
    };
  }

  decisions(before: number | null, limit: number, pkg: string | null) {
    const rows = this.sql(
      `SELECT * FROM decisions WHERE id < ? ${pkg ? "AND package = ?" : ""} ORDER BY id DESC LIMIT ?`,
      before ?? Number.MAX_SAFE_INTEGER, ...(pkg ? [pkg] : []), limit);
    return { decisions: rows, next_before: rows.length === limit ? (rows.at(-1)!.id as number) : null };
  }

  /** How well the feed does against the sweep, and whether the rule ever wanted a key twice. */
  dryRunReport() {
    const now = this.deps.now();
    const minutes = (query: string) => {
      const sorted = this.sql(query).map((r) => r.d / MINUTE).sort((a, b) => a - b);
      const at = (p: number) => { const v = percentile(sorted, p); return v === null ? null : Math.round(v * 10) / 10; };
      return { n: sorted.length, p50: at(50), p90: at(90), max: at(100) };
    };
    const rows = this.sql(
      `SELECT stream, count(*) AS commits,
         sum(feed_at IS NOT NULL AND sweep_at IS NOT NULL) AS seen_by_both,
         sum(feed_at IS NOT NULL AND sweep_at IS NULL) AS feed_only,
         sum(feed_at IS NULL AND sweep_at IS NOT NULL) AS sweep_only,
         sum(first_signal = 'feed') AS found_first_by_feed, sum(first_signal = 'sweep') AS found_first_by_sweep,
         sum(first_signal = 'sweep' AND feed_at IS NULL AND first_at < ${now - FEED_MISS_AFTER}) AS missed_by_feed
       FROM commits WHERE is_head = 1 AND first_signal <> 'manual' GROUP BY stream`);
    const duplicates = this.sql(
      `SELECT package, stream, branch, sha, epoch, count(*) AS times FROM decisions
       WHERE kind = 'would-build' AND reason <> 'manual' GROUP BY package, stream, branch, sha, epoch HAVING count(*) > 1 LIMIT 50`);
    return {
      since: this.sql("SELECT min(seen_at) AS t FROM heads")[0]!.t,
      commits: rows,
      feed_agreement: STREAMS.map((stream) => {
        const confirmed = this.get<{ asked: number; equal: number }>(`feed_confirmed_${stream}`);
        const cached = this.get<{ cached?: { compared: number; equal: number } }>(`feed_${stream}`)?.cached;
        return {
          stream,
          new_entries_checked_with_git: confirmed?.asked ?? 0, equal_to_git: confirmed?.equal ?? 0,
          other_entries_in_last_check: cached?.compared ?? 0, equal_to_stored_head: cached?.equal ?? 0,
        };
      }),
      feed_named_a_commit_never_seen_as_head: this.sql("SELECT count(*) AS n FROM commits WHERE is_head = 0")[0]!.n,
      minutes_from_commit_to_feed: minutes("SELECT feed_at - committed_at AS d FROM commits WHERE is_head = 1 AND first_signal = 'feed' AND feed_at IS NOT NULL AND committed_at IS NOT NULL"),
      minutes_feed_after_sweep: minutes("SELECT feed_at - sweep_at AS d FROM commits WHERE is_head = 1 AND first_signal = 'sweep' AND feed_at IS NOT NULL"),
      minutes_sweep_after_feed: minutes("SELECT sweep_at - feed_at AS d FROM commits WHERE is_head = 1 AND first_signal = 'feed' AND sweep_at IS NOT NULL AND feed_at IS NOT NULL"),
      would_build: this.sql("SELECT count(*) AS n FROM decisions WHERE kind = 'would-build'")[0]!.n,
      would_build_duplicates: duplicates.length,
      duplicates,
      last_sweep: this.get("last_sweep"),
      notes: "feed_agreement: new_entries_checked_with_git counts, since the start, entries looked up on git.bioconductor.org when they appeared; the others are only compared with the head stored earlier. Commit dates are earlier than pushes, so minutes_from_commit_to_feed is an upper bound on the feed's delay. missed_by_feed counts heads the sweep found that the feed still did not show an hour later. would_build_duplicates must be 0.",
    };
  }
}
