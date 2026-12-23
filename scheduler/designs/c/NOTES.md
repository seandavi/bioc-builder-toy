# Design C: flow

**The idea.** The page follows commits on their way: waiting for a turn, source package, the checks on three platforms,
container images, delivery. Each step is a column in which builds sink the longer they stay, so what is held up is at
the bottom and what is normal is in the shaded part.

To look at it, run `python3 -m http.server 8790 --bind 127.0.0.1 --directory scheduler/designs` and open
<http://127.0.0.1:8790/c/?state=busy>. The bar at the top switches between the states (`quiet`, `busy`, `release`, `trouble`),
shows a page without any builds, and one that has lost its connection. Everything on it is invented.

## How each visitor's question is answered

| Visitor | Question | Answer |
|---|---|---|
| Package developer | Has my commit been seen? | *Find a package* → its way, whose first point is the commit, when it was made and when it was seen |
| | Is it building, did it pass? | One sentence per version (devel, release), then the same steps down the page: done, here now, still to come, failed |
| | Where is the log? | At the step it belongs to |
| Team | Is it healthy? | Marks inside the shaded parts; as many builds leave each step in an hour as enter it. The box of problems is there only when there are any |
| | What is stuck? | Marks low in a column. *Held up* names the builds that are late, longest first |
| | Is it us, GitHub or a package? | Each problem says whose it is, and is repeated at the step it affects. Under each step, *failed* (the package) and *stopped* (a machine or a download) are counted apart |
| Curious | What is this? | Two short paragraphs under the headline; each step says what happens in it; the legend is below the picture |
| | What is it doing now? | The picture, from left to right. On a phone, from top to bottom |

macOS is a step of its own among the checks, with the Macs taken and the jobs that wait for one.

Addresses that can be shared: `?package=DESeq2`, `?step=macos&min=30&max=60`, `?broke=windows&whose=other`, `?show=failed`,
`?cause=download`. Every number in the picture is a link to such an address.

## Data it needs that the scheduler does not have

- **When a build entered and left each step.** It follows from when each job became ready and ended. `jobs` has when it
  started and ended; GitHub's `workflow_job` event for a queued job carries the time it became ready.
- **Usual times per step**: the middle, and what nine in ten stay under, over 24 hours. Also how many builds entered and
  left each step in the last hour.
- **The step in which a build failed, and the cause** (bioc-infrastructure#365).
- **The ages of all waiting builds**, as seven numbers, not only the first 100 builds; and the pace of the line: builds
  started per half hour.
- **The builds in one step, by age**, as pages; lists of builds by result; and the builds of one package.
- **That a platform gives no machines, and that the registry does not answer**, each with the time it began.
- The limit of 50 Macs, as a setting, and the number of macOS jobs that wait.
- The GitHub id of each job, for the link to its log: it is stored, and not sent today.

## Size and rate

From `node ../check.mjs`: the JSON the page draws from, and what changes in it every 5 seconds as a JSON merge patch,
over ten minutes of invented time.

| State | Front page | gzipped | Average update | Largest | Per minute, gzipped |
|---|---|---|---|---|---|
| busy: 471 jobs running, 57 waiting | 20.2 KB | 4.4 KB | 0.2 KB | 2.6 KB | 2.8 KB, 1.6 KB |
| release: 231 running, 3,808 builds waiting | 16.1 KB | 4.8 KB | 0.9 KB | 3.1 KB | 11.4 KB, 4.3 KB |
| trouble | 7.8 KB | 2.5 KB | 0.3 KB | 2.6 KB | 3.9 KB, 2.0 KB |
| quiet | 3.0 KB | 1.0 KB | 0.1 KB | 2.0 KB | 0.7 KB, 0.6 KB |

The busy state is a wave of long jobs, so few of them start or end while it is measured. **At 500 jobs that come and go
as in the release state, expect about 25 KB a minute** before compression (11.4 KB × 500 / 231): 5 MB a minute for 200
viewers. That is an estimate, not a measurement. A package's page is 3 to 6 KB and a list of 100 builds 25 KB; both are
asked for once and could be cached like `/api/state`. Marks sink without any data being sent, because the page has the
time at which each build entered its step.

For comparison, today's page resends a section when anything in it changes, at about 1.2 KB per build (measured on
the live page's list of finished builds): about 100 KB each time for 88 builds.

## What it does badly

- **It takes a moment to learn** that down means longer, and that one build can be in three columns. The columns do not
  add up to the number of builds.
- **A step does not tell waiting from working.** A build that waits for a Mac and one that is being checked on a Mac have
  the same mark; a sentence gives the numbers.
- **"Usual" is the last 24 hours**, so on a bad day late builds make lateness normal: in the trouble state most macOS
  builds that wait are not marked late.
- **The marks have no names.** A package needs a search or a click on a number.
- **In release week one cell holds nearly everything**, drawn as 60 marks "and 3,748 more".
- **How full the machines are** is shown for macOS only, and there is no history.
- **In a quiet hour it is an almost empty table.** On a phone the steps are far apart, and comparing them needs scrolling.
- A build that fails on one platform goes on with the others, so "went wrong here" does not mean that it ended here.
