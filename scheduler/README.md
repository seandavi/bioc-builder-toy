# bioc-scheduler

Decides which Bioconductor packages this repository builds, starts the builds, follows them, and
shows all of it on one live page. It is a Cloudflare Worker with one Durable Object, which holds
the state in SQLite and wakes itself with an alarm. Design:
[ADR 0021](https://seandavi.github.io/bioc-infrastructure/adr/0021-builders-push-finished-builds-the-registry-only-listens.html).

It starts in **dry run**: it watches every software package and records what it would build, and
builds nothing.

## What it does

- **Watches** the packages in Bioconductor's software manifest, on `devel` and the release branch.
  - *Feed*, every 5 minutes: bioconductor.org's commit feeds. An entry is a hint; the scheduler
    asks git for the branch head before it acts.
  - *Sweep*, every 4 hours: the branch heads of every package on git.bioconductor.org, 5 requests at
    a time, 100 packages per alarm. It takes about 11 minutes and finds what the feed missed. If most
    of a batch fails, the sweep tries it three times, 10 minutes apart, then goes on and returns to
    it at the end. Packages it could not read are counted and named on the page.
- **Decides**: a build is wanted when the package's commit or the stream's *epoch* differs from the
  last one acted on. The first sight of a package only records where it stands. Decisions made in
  dry run count as acted on, so going live does not start a backlog.
  - There is at most one automatic build per package, branch, commit and epoch, plus one retry after
    an infrastructure failure. The primary key of the table `build_keys` enforces it, also when a
    branch goes back to an earlier commit. Only a build asked for by hand can repeat one.
  - What is queued is dropped when the head, the epoch, the release branch or the build list changes,
    and checked against all four again just before it is sent. The head is the one git last reported,
    at most minutes old if the feed works. A manual build that has not started follows the branch to
    the newer commit.
- **Dispatches** `build-package.yml` on `main`, only for packages in
  [`build-list.json`](build-list.json) and only in live mode. One run at a time per package and stream.
  - If a dispatch gets no answer, the scheduler looks for its run by id. If there is none after 10
    minutes, the build **needs review**: it is not sent again by itself, gives up its slot but keeps
    its commit from being built, and a person resolves it (below). A run that shows up after all is
    picked up.
- **Follows** runs through GitHub webhooks, and asks GitHub about a run it has not heard of for 10
  minutes. Only runs of that workflow, dispatched on `main`, are taken for its own.
- **Judges** a run when it has ended, from GitHub's full list of the attempt's jobs. BiocCheck is
  advisory: its result is shown, and a run in which nothing else failed has passed.
- **Retries** once after an infrastructure failure: the run was cancelled or never started, a runner
  was lost, or GitHub refused the dispatch. If any job failed because of the package, there is no
  retry. A job that stopped at its time limit counts as the package's failure.
- **Checks delivery**: asks the registry for its receipt after a run ends, and shows the build as
  undelivered if there is none after 30 minutes. Nothing is decided from this.

The page's columns come from the job names that the builder's README documents (`build / linux-...`,
`docker / docker-...`). Change them together: `stagesOf()` in `src/decide.ts`.

## The page and the API

Everything here is public and read-only.

| Path | What |
|---|---|
| `/` | The dashboard. `/?demo=1`, `?demo=dry` and `?demo=empty` show invented data |
| `/api/state` | What the dashboard shows, as JSON |
| `/api/decisions` | Every decision, newest first; `?limit=` (up to 200), `?before=<next_before>`, `?package=` |
| `/api/dry-run-report` | Feed against git and sweep: agreement, commits seen by each, delays, misses. `would_build_duplicates` must be 0 |
| `/live` | WebSocket: a snapshot, then the sections that changed |

One Durable Object does the scheduling and answers these, so the public is kept away from it:

- The JSON answers come from the cache of the nearest Cloudflare data center: 5 seconds for the state
  and decisions, 60 for the report. Unknown query parameters are ignored.
- What the cache cannot answer is limited to 60 requests a minute per viewer and route. A viewer is
  an IPv4 address or an IPv6 /64.
- `/live` takes 200 viewers, 8 per address. A page that has not pinged for 3 minutes is dropped, and
  one that sends anything but a ping is cut off. Without a place, the page reads `/api/state` every 15
  seconds and says so.
- Cloudflare's cache does nothing on `workers.dev`. There only the request limit protects the object,
  so give the Worker a custom domain before publishing its address.

## Settings

Kept in the Durable Object and changed with `POST /admin/...`, a JSON body and
`Authorization: Bearer <admin key>`.

| Route | Body | |
|---|---|---|
| `/admin/settings` | `{"mode": "live"}` | `dry-run` (default) or `live`. Dry run stops all dispatching at once, manual builds too |
| | `{"paused": true}` | Holds the queue. Manual builds still start |
| | `{"max_active": 3}` | Most runs at a time, 0 to 20 |
| `/admin/epoch` | `{"stream": "devel"}` | Adds 1 to the stream's epoch: every package of the stream is wanted again. For a new R or image. In live mode it is refused with the number of builds it starts; send that back as `"confirm": 12` |
| `/admin/versions` | `{"release": "3.24", "devel": "3.25"}` | After a Bioconductor release. The new branch starts from baselines, and what is queued for the old one is dropped |
| `/admin/build` | `{"package": "limma", "stream": "devel"}` | Build the current head now, whatever was tried before. Build list only. If that commit is already queued, it moves to the front |
| `/admin/resolve` | `{"id": "limma-1a2b3c4d-5e6f7a8b", "action": "adopt", "run_id": 123}` | For a build that needs review: follow this run. The run must carry the id in its title |
| | `{"id": "...", "action": "resend"}` | No run started: send it again, if its commit is still the head |
| | `{"id": "...", "action": "close"}` | No run started: leave it |

Before `resend` or `close`, look for the id in the titles of the
[workflow's runs](https://github.com/seandavi/bioc-builder-toy/actions/workflows/build-package.yml):
after either, a run that does turn up is not followed.

The scheduler reads the versions in bioconductor.org's `config.yaml` daily. If they differ from its
own, the dashboard says so and nothing changes until someone calls `/admin/versions`.

`build-list.json` is an array of package names, e.g. `["limma", "edgeR"]`, 20 at most: with more,
nothing is dispatched and the page says why. It is empty until the maintainer fills it, and a change
takes effect with the next deploy.

History is kept for a year and up to 50,000 decisions, 50,000 commits and 5,000 builds. What prevents
repeated builds is stored apart and does not depend on it.

## Secrets

| Name | For |
|---|---|
| `GITHUB_DISPATCH_TOKEN` | Starting and reading runs. A fine-grained token for this repository only, with *Actions: read and write* and nothing else. Live mode is refused without it |
| `GITHUB_WEBHOOK_SECRET` | Checking webhook signatures. Without it `/github/webhook` answers 503 |
| `ADMIN_KEY` | The admin routes. Without it they answer 503 |

A dry run needs none of them.

## Working on it

```sh
npm ci
npm test && npm run typecheck && npm run check:deploy
npm run demo     # the page with invented data, no scheduler
npm run dev      # the real thing in dry run; it does read the feeds and sweep git.bioconductor.org
```

`src/decide.ts` holds the rules, `src/sources.ts` the parsers, `src/core.ts` the scheduler over a SQL
function, a fetch and a clock (so the tests run it on `node:sqlite` without network), and
`src/index.ts` the Worker around it, which `test/runtime.test.ts` runs in Cloudflare's runtime.
`public/` is served as it is; there is no build step.

## Deploying

1. In Cloudflare, connect this repository to a Worker named `bioc-scheduler` (Workers Builds) with
   root directory `scheduler` and deploy command `npx wrangler deploy`. Or run that command by hand.
   The first deploy starts a dry run, with the first sweep recording baselines.
2. Set the admin key: `npx wrangler secret put ADMIN_KEY`.
3. Let it run for some days and read `/api/dry-run-report`.
4. Before going live: check that the builder on `main` has the job names in its README, fill
   `build-list.json`, set `GITHUB_DISPATCH_TOKEN` and `GITHUB_WEBHOOK_SECRET`, and add a webhook to
   this repository: payload URL `https://<worker>/github/webhook`, content type `application/json`,
   the same secret, events *Workflow runs* and *Workflow jobs*.
5. `POST /admin/settings` with `{"mode": "live"}`.

To stop everything, set the mode back to `dry-run`. Runs that already started go on.
