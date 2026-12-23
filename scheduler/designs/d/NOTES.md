# Design D: packages, after the review

**The idea.** Design B (search first, one page per package) after the independent review of A, B and C
(bioc-infrastructure#391), with a table of builds and machines from A and the list of what is held up from C. The page
begins with whether something is wrong. Everything else is a short preview with a link to the whole list.

To look at it, run `python3 -m http.server 8790 --bind 127.0.0.1 --directory scheduler/designs` and open
<http://127.0.0.1:8790/d/?state=busy>. The bar at the top switches between the states (`quiet`, `busy`, `release`, `trouble`),
shows a page without any builds, and one that has lost its connection. Everything on it is invented.

## How each visitor's question is answered

| Visitor | Question | Answer |
|---|---|---|
| Package developer | Has my commit been seen? | Type the name → its page: the commit, and the times it was seen, started, finished and delivered |
| | When is it my turn? | On its page: its place in the queue, and when its turn comes at the present pace. The front page has only the whole queue |
| | Is it building, did it pass? | At the top of its page, one line per version, then a sentence. What holds it up is named, with how long that job usually takes and whose problem it is |
| | Where is the log? | In the table of jobs, one link per job. The check results have a link of their own for each version |
| Team | Is it healthy? | The first line: the problems and whose they are, or that none is known. Then when commits were last looked for |
| | What is stuck? | *Held up*, longest first: package, job, how long, how long it usually takes. `?show=held` has all of them |
| | Is it us, GitHub or a package? | Each problem says whose it is. *Failed* (the package) and *stopped* (a machine or a download) are separate, with separate marks |
| | How full is it? | *Builds and machines*: running, the limit, waiting, and since when the first waits; and the last 24 hours as small charts |
| Curious | What is this? | Two short paragraphs beside the search. Every other page says that the builds only give reports, and links to them |
| | What is it doing now? | The headline, and the names of the builds that started last with the job they are at |

Addresses that can be shared: those of B, and `?show=held`.

## What changed from B, by point of the review

| The review asked for | Now |
|---|---|
| Problems and a health summary before the introduction | They are the first thing on the page. Without problems it says so. On a phone the search still begins on the first screen of the page itself, below 157 pixels of the mockup's bar |
| Builds waiting to start told apart from jobs waiting for machines | Two rows of one table, and never a number without its unit: "no build waits to start", "34 jobs wait for a Mac". B's sentence "none wait" is gone |
| A's platforms, Mac limit, waits and history | The same table. In a quiet hour the three platforms are left out, as rows of nothing |
| C's named delays and the last look for commits | *Held up*, and a sentence in the summary. Unlike C, a running job and one that waits for a machine are told apart, and with no Macs at all every build that waits for one is listed: 25 in the trouble state, where C has 10 |
| Arrival, start rate and time to clear together; a package's place apart | *Queue*: came in, started, empty in. The place is on the package's page only |
| Previews with "See all" | At most 5 entries each. Heights are below |
| Focus kept by identity | Redraws change the elements that are there and no longer replace them (`show` in `shared.js`). If the focused row leaves the list, the focus goes to the heading of its section |
| No stale "just now" | Without new data, `ago` gives the time of day, and "now" becomes "at 08:21". This also holds when the visitor pauses the page |
| The report-only explanation on shared pages; links to check results | On every page; one link per version on a package's page, and one for all packages in the list at the right |

Where the review was wrong, or not strict enough:

- **B did show a package's place in the queue,** on its page. It was the front page that could be read as one's own wait.
  New is when its turn comes. That holds because the real queue is in order of arrival, with repeats by hand first
  (`src/core.ts`, `ORDER BY reason <> 'manual', queued_at`).
- **The search of A and C did worse than lose the focus:** the next redraw deleted what had been typed. B was not affected.
- **The page without a connection had a second fault:** the notice said "4 min ago" over data that was made for the
  present moment. Now both are of the same time.

The faults in `shared.js` (focus, typing, times, title of the tab, a connection that comes back) are repaired for A, B
and C too. With a connection they look exactly as before: 48 views were compared pixel by pixel. Words in their own
files are as they were reviewed, such as B's "Right now".

## Data it needs that the scheduler does not have

- Everything in B's list: builds of one package, lists as pages, names for the search, when a job became ready, the place in
  the queue and its pace, usual times, causes of failures (bioc-infrastructure#365), and problems of a platform or the registry.
- **Running and waiting jobs per platform**, and the limits of 500 jobs and 50 Macs as settings.
- **The same every quarter of an hour for 24 hours**, for the charts: 8 numbers each time.
- **Which builds are held up, and by which job.** It follows from when jobs became ready and started, and the usual times.
  Held up is: running over twice as long as nine in ten jobs of its kind and over 30 minutes; waiting over an hour for a
  machine; or needing a platform without any machines. The hour is a guess, to be set from real waits.
- **When commits were last looked for.**
- **The address of a package's check results**: `packages/checks` in bioc-infrastructure has `/{branch}/package/{name}/`.
  Those pages are a pilot, and made anew about once an hour, so they can be older than the build shown here.

## Size and rate

From `node ../check.mjs`: the JSON the page draws from, and what changes in it every 5 seconds as a JSON merge patch,
over ten minutes of invented time.

| State | Front page | gzipped | Average update | Largest | Per minute, gzipped | B, per minute |
|---|---|---|---|---|---|---|
| busy: 471 jobs running, 57 waiting | 3.5 KB | 1.2 KB | 0.1 KB | 0.9 KB | 1.3 KB, 1.2 KB | 2.6 KB |
| release: 231 running, 3,808 builds waiting | 3.6 KB | 1.3 KB | 0.2 KB | 1.1 KB | 3.0 KB, 2.2 KB | 4.3 KB |
| trouble | 3.8 KB | 1.3 KB | 0.2 KB | 0.7 KB | 1.9 KB, 1.5 KB | 1.9 KB |
| quiet | 2.6 KB | 0.7 KB | under 0.1 KB | 0.3 KB | 0.4 KB, 0.6 KB | 0.3 KB |

The busy state is a wave of long jobs, so few of them start or end while it is measured. **At 500 jobs that come and go
as in the release state, expect about 7 KB a minute** before compression (3.0 KB × 500 / 231), 1.3 MB a minute for 200
viewers. That is an estimate, not a measurement. A package's page is 3 to 5 KB and a list of 100 builds 25 KB, as in B.

## Height on a phone

Pixels at a width of 390, with the mockup's bar of 157.

| State | B | D | Search begins at, D |
|---|---|---|---|
| quiet | 3,028 | 2,239 | 474 |
| busy | 7,304 | 3,773 | 578 |
| release | 7,707 | 3,612 | 529 |
| trouble | 5,879 | 4,128 | 925 (B: 690 in every state) |

A package's page became longer: 3,383 instead of 2,993 for toySpotLite in the trouble state, because of the explanation, what
holds it up, and the check results. One that waits to start is shorter, because its jobs are not listed yet.

## What was tried in a browser

In headless Chromium, by script, with a clock that runs fast:

- **Keyboard only:** from the skip link to the search, a package, and *Earlier builds*. On four pages at two widths, Tab
  reaches every link and control once, in order, inside the window and with an outline.
- **Focus:** each link and control of seven pages (the first 60 of the longest) was focused for two minutes of redraws. It
  stayed, or went to the heading of the section when its row had left. Typing survives in all four designs.
- **Connection:** the browser goes offline for five minutes and comes back. While it is lost nothing says "now" or "ago"
  but the notice, and nothing moves; afterwards the page is up to date, the focus is where it was, and both changes are announced.
- **Screen reader:** ten minutes of release week change nothing in a live region.
- **axe-core** (WCAG 2.2 A and AA, and best practice): no violations in 236 page views of all designs, light and dark, 1280 and 390.
- No page scrolls sideways at 320, 390, 768, 1000 or 1280.

**Not tried:** a screen reader, a real phone, Firefox and Safari, zoom to 400 % and enlarged text, newcomers. The connection is
that of the browser; the real one is a WebSocket, and a server that is reachable but sends nothing was not simulated. All links
to logs, commits and check results end at a page of the mockup.

## What it does badly

- **In trouble the search moves down.** With three problems it begins at the bottom of a phone's first screen.
- **Previews move.** In release week the newest builds change every few seconds, and a row can leave while someone is about
  to use it. The focus then goes to the heading; *Pause updates* or *See all* helps.
- **The charts are tiny**, each half with its own scale, and on a phone without numbers. They show when a day was unusual, not by how much.
- **"Usual" is the last 24 hours**, as in C: a day on which everything is slow makes slow normal.
- **There are more numbers on the front page than in B.** *Builds* and *jobs* have to be told apart by the reader, too, even
  though the table says what each is.
- **The names of all builds under way are a click away.** B had all 88 in sight on a wide screen.
- **Platforms come and go**: their rows appear once more than 50 jobs run, one waits, or something is wrong.
