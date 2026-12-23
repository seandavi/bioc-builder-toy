# Design A: machines

**The idea.** The page is a picture of the 500 machines GitHub lends: one square per machine, grouped by
platform, with the jobs that have none standing in line beside them. Everything else, packages included,
is reached from there.

To look at it, run `python3 -m http.server 8790 --bind 127.0.0.1 --directory scheduler/designs` and open
<http://127.0.0.1:8790/a/?state=busy>. The bar at the top switches between the states (`quiet`, `busy`, `release`, `trouble`),
shows a page without any builds, and one that has lost its connection. Everything on it is invented.

## How each visitor's question is answered

| Visitor | Question | Answer |
|---|---|---|
| Package developer | Has my commit been seen? | *Find a package* → its page: the commit, when it was made and when it was seen, or its place in the line |
| | Is it building, did it pass? | The same page: one sentence per version (devel, release), then every job, how long it waited for a machine and how long it ran |
| | Where is the log? | In that table, one link per job |
| Team | Is it healthy? | The headline (machines at work, jobs without one), and the box of problems, which is there only when there are any |
| | What is stuck? | A long line beside a platform; squares marked *slow*; *not answering* squares when GitHub gives no machines. The platform's name opens all its jobs, those that waited longest first |
| | Is it us, GitHub or a package? | Each problem says whose it is. *Failed* (the package) and *stopped* (a machine or a download) are counted apart everywhere |
| Curious | What is this? | Two short paragraphs under the headline, legends below the picture and the results |
| | What is it doing now? | The headline and the picture |

macOS comes first, in a frame of its own, because its limit of 50 is separate. Linux and Windows have no limits
of their own and share what is left of the 500, so the machines they could still take are drawn once, for both.

Addresses that can be shared: `?package=DESeq2`, `?platform=macos&only=waiting`, `?show=failed`, `?show=waiting&page=2`,
`?cause=download`.

## Data it needs that the scheduler does not have

- **When a job became ready**, to know how long it waits. `jobs` has only its start. GitHub's `workflow_job` event
  for a queued job carries the time.
- **All jobs, not one cell per platform**: `stageCells()` merges two architectures into one.
- **The machines in use every 15 minutes** for 24 hours, per platform, with the length of the line: 96 rows of 7 numbers.
- **The limits** (500 jobs, 50 macOS), as settings.
- **Usual times** per kind of job, from finished jobs, to call one slow.
- **The cause of each failure**, and that many are the same (bioc-infrastructure#365).
- **That a platform gives no machines, and that the registry does not answer**, each with the time it began.
- **The builds of one package**, and lists of builds by result, as pages. The state has only the last 25 finished
  and the first 100 waiting.
- **The pace of the line**: builds started per half hour.
- The GitHub id of each job, for the link to its log: it is stored, and not sent today.

## Size and rate

From `node ../check.mjs`: the JSON the page draws from, and what changes in it every 5 seconds as a JSON merge patch,
over ten minutes of invented time.

| State | Front page | gzipped | Average update | Largest | Per minute, gzipped |
|---|---|---|---|---|---|
| busy: 471 jobs running, 57 waiting | 46.1 KB | 6.2 KB | 0.3 KB | 3.0 KB | 3.8 KB, 2.0 KB |
| release: 231 running, 3,808 builds waiting | 23.7 KB | 4.5 KB | 1.1 KB | 3.6 KB | 13.7 KB, 4.7 KB |
| trouble | 11.5 KB | 2.6 KB | 0.4 KB | 2.8 KB | 4.4 KB, 2.1 KB |
| quiet | 5.3 KB | 1.3 KB | 0.1 KB | 2.0 KB | 0.8 KB, 0.7 KB |

The busy state is a wave of long jobs, so few of them start or end while it is measured. **At 500 jobs that come and go
as in the release state, expect about 30 KB a minute** before compression (13.7 KB × 500 / 231): 6 MB a minute for 200
viewers. That is an estimate, not a measurement. A package's page is 2 to 5 KB and a list of 100 builds 25 KB; both are
asked for once and could be cached like `/api/state`.

For comparison, today's page resends a section when anything in it changes, at about 1.2 KB per build (measured on
the live page's list of finished builds): about 100 KB each time for 88 builds.

## What it does badly

- **It shows jobs, and visitors think in packages.** 471 squares have no names until one is pointed at or the list is
  opened. A mouse can open a square's package; keyboard and touch users go through the platform's list.
- **A developer's question takes a search**, and nothing about any one package is on the front page except the last eight results.
- **A quiet page is mostly empty squares.** They are true, and say little.
- **In release week it can look idle**: half the machines are free while thousands of builds wait, because the number of
  builds at a time is what limits. The page says so in a sentence, not in the picture.
- **It does not show where in its way a build is.** A build that waits only for a Mac looks like any other.
- On a phone the picture of free machines takes a third of a screen.
- It sends the most data of the three, because it has every job.
