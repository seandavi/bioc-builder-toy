# Design B: packages

**The idea.** The page is an index of packages, like the one at the end of a book: search first, and every package has a
page with its own address. What the system as a whole is doing is told by which names are in the index, and how many.

To look at it, run `python3 -m http.server 8790 --bind 127.0.0.1 --directory scheduler/designs` and open
<http://127.0.0.1:8790/b/?state=busy>. The bar at the top switches between the states (`quiet`, `busy`, `release`, `trouble`),
shows a page without any builds, and one that has lost its connection. Everything on it is invented.

## How each visitor's question is answered

| Visitor | Question | Answer |
|---|---|---|
| Package developer | Has my commit been seen? | Type the name (matches appear while typing, with the state of those on the front page) → its page: the commit, and the times it was seen, started, finished and delivered |
| | Is it building, did it pass? | At the top of the page, one line per version (devel, release), then a sentence with how long builds usually take |
| | Where is the log? | In the table of jobs, one link per job. Earlier builds are below it |
| Team | Is it healthy? | The sentence under the search, and the counts at the left. The box of problems is there only when there are any |
| | What is stuck? | Builds that take much longer than usual are named above the index. *Need a Mac* lists the builds that wait for one |
| | Is it us, GitHub or a package? | Each problem says whose it is. *Failed* (the package) and *stopped* (a machine or a download) are separate lists with separate marks |
| Curious | What is this? | Two short paragraphs beside the headline. The list at the left is also the legend: each mark, its name, what it means, and how many |
| | What is it doing now? | *Building now*, from A to Z, with the jobs done of each |

Addresses that can be shared: `?package=DESeq2`, `?show=failed&stream=devel`, `?show=macs`, `?show=waiting&page=2`,
`?cause=download`, `?show=all&letter=D`. The real page could use `/package/DESeq2`, for which the Worker has to serve the
same page for every such path.

## Data it needs that the scheduler does not have

- **The builds of one package** with their jobs, whatever their age. `/api/decisions?package=` has decisions, not builds.
- **Lists of builds by result, version and cause**, as pages. The state has only the last 25 finished and the first 100 waiting.
- **The names of all packages** as a small file for the search: 27.8 KB, 12.3 KB gzipped, which changes rarely. The
  scheduler has them in `packages`.
- **When a job became ready**, for the time it waited, and for the list of builds that need a Mac. `jobs` has only its start.
- **A build's place in the line**, and the pace of the line: builds started per half hour.
- **Usual times** of builds and of each kind of job.
- **The cause of each failure**, and that many are the same (bioc-infrastructure#365).
- **That a platform gives no machines, and that the registry does not answer**, each with the time it began.
- The GitHub id of each job, for the link to its log: it is stored, and not sent today.

## Size and rate

From `node ../check.mjs`: the JSON the page draws from, and what changes in it every 5 seconds as a JSON merge patch,
over ten minutes of invented time.

| State | Front page | gzipped | Average update | Largest | Per minute, gzipped |
|---|---|---|---|---|---|
| busy: 471 jobs running, 57 waiting | 14.9 KB | 5.1 KB | 0.2 KB | 1.0 KB | 2.6 KB, 1.9 KB |
| release: 231 running, 3,808 builds waiting | 15.7 KB | 5.5 KB | 0.4 KB | 1.4 KB | 4.3 KB, 2.7 KB |
| trouble | 9.8 KB | 3.3 KB | 0.2 KB | 0.7 KB | 1.9 KB, 1.5 KB |
| quiet | 3.2 KB | 1.3 KB | under 0.1 KB | 0.2 KB | 0.3 KB, 0.5 KB |

The busy state is a wave of long jobs, so few of them start or end while it is measured. **At 500 jobs that come and go
as in the release state, expect about 9 KB a minute** before compression (4.3 KB × 500 / 231): 2 MB a minute for 200
viewers. That is an estimate, not a measurement. A package's page is 3 to 5 KB and a list of 100 builds 25 KB; both are
asked for once and could be cached like `/api/state`. This design makes the most such requests, because its visitors
open packages.

For comparison, today's page resends a section when anything in it changes, at about 1.2 KB per build (measured on
the live page's list of finished builds): about 100 KB each time for 88 builds.

## What it does badly

- **The machines are only numbers.** How full Linux and Windows are is not shown at all, and macOS has one line at the left.
- **There is no history**: nothing says whether today is unusual, or when a line began to grow.
- **Many names look alike.** 88 builds from A to Z help someone who looks for one, and tell a newcomer little more than "many".
- **What is stuck has to be written out**, because a list in alphabetical order hides it. Only builds that take much longer
  than usual are named, not the step that holds them.
- **On a phone the index is long**: 7,200 pixels in the busy state, and the list of counts comes before it.
- **In a quiet hour it is a list of old results** under a large search field.
- Two versions of one package are two entries.
