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
    a time, 100 packages per alarm. It takes about 12 minutes and finds what the feed missed.
- **Decides**: a build is wanted when the package's commit or the stream's *epoch* differs from the
  last one acted on. The first sight of a package only records where it stands. A newer commit
  replaces a queued one. Decisions made in dry run count as acted on, so going live does not start
  a backlog.
- **Dispatches** `build-package.yml`, only for packages in [`build-list.json`](build-list.json) and
  only in live mode. One run at a time per package and stream. If a dispatch gets no answer, the
  scheduler looks for the run by its id and does not send another until GitHub's list of runs shows
  that none started.
- **Follows** runs through GitHub webhooks, and asks GitHub about a run it has not heard of for 10
  minutes.
- **Retries** once after an infrastructure failure: the run was cancelled or never started, a runner
  was lost, or the dispatch failed. If any job failed because of the package, there is no retry. A
  job that stopped at its time limit counts as the package's failure.
- **Checks delivery**: asks the registry for its receipt after a run ends, and shows the build as
  undelivered if there is none after 30 minutes. Nothing is decided from this.

## The page and the API

Everything here is public and read-only.

| Path | What |
|---|---|
| `/` | The dashboard. `/?demo=1`, `?demo=dry` and `?demo=empty` show invented data |
| `/api/state` | What the dashboard shows, as JSON |
| `/api/decisions` | Every decision, newest first; `?limit=` (up to 200), `?before=<next_before>`, `?package=` |
| `/api/dry-run-report` | Feed against sweep: commits seen by each, delays, misses. `would_build_duplicates` must be 0 |
| `/live` | WebSocket: a snapshot, then the sections that changed |

## Settings

Kept in the Durable Object and changed with `POST /admin/...`, a JSON body and
`Authorization: Bearer <admin key>`.

| Route | Body | |
|---|---|---|
| `/admin/settings` | `{"mode": "live"}` | `dry-run` (default) or `live`. Dry run stops all dispatching at once, manual builds too |
| | `{"paused": true}` | Holds the queue. Manual builds still start |
| | `{"max_active": 3}` | Most runs at a time, 0 to 20 |
| `/admin/epoch` | `{"stream": "devel"}` | Adds 1 to the stream's epoch: every package of the stream is wanted again. For a new R or image |
| `/admin/versions` | `{"release": "3.24", "devel": "3.25"}` | After a Bioconductor release. The new branch starts from baselines |
| `/admin/build` | `{"package": "limma", "stream": "devel"}` | Build the current head now, whatever was tried before. Build list only |

The scheduler reads the versions in bioconductor.org's `config.yaml` daily. If they differ from its
own, the dashboard says so and nothing changes until someone calls `/admin/versions`.

`build-list.json` is an array of package names, e.g. `["limma", "edgeR"]`. It is empty until the
maintainer fills it, and a change takes effect with the next deploy.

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
`src/index.ts` the Worker around it. `public/` is served as it is; there is no build step.

## Deploying

1. In Cloudflare, connect this repository to a Worker named `bioc-scheduler` (Workers Builds) with
   root directory `scheduler` and deploy command `npx wrangler deploy`. Or run that command by hand.
   The first deploy starts a dry run, with the first sweep recording baselines.
2. Set the admin key: `npx wrangler secret put ADMIN_KEY`.
3. Let it run for some days and read `/api/dry-run-report`.
4. Before going live: fill `build-list.json`, set `GITHUB_DISPATCH_TOKEN` and `GITHUB_WEBHOOK_SECRET`,
   and add a webhook to this repository: payload URL `https://<worker>/github/webhook`, content type
   `application/json`, the same secret, events *Workflow runs* and *Workflow jobs*.
5. `POST /admin/settings` with `{"mode": "live"}`.

To stop everything, set the mode back to `dry-run`. Runs that already started go on.
