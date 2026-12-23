// Design D in a real browser: keyboard only, focus across redraws, losing and regaining the connection.
process.env.PLAYWRIGHT_BROWSERS_PATH ??= "/data/davsean/tmp/designs/browsers";
const { chromium } = await import("/data/davsean/tmp/designs/pw/node_modules/playwright/index.mjs");
const b = await chromium.launch(); const U = "http://127.0.0.1:8790/"; let bad = 0;
const say = (name, ok, x = "") => { if (!ok) bad++; console.log(ok ? "ok  " : "FAIL", name, x); };
const open = async (path, width = 1280, clock = true) => { const c = await b.newContext({ viewport: { width, height: width < 500 ? 844 : 900 } }); const p = await c.newPage(); p.on("pageerror", (e) => say("error on " + path, false, e.message)); if (clock) await p.clock.install(); await p.goto(U + path); if (clock) await p.clock.runFor(200); return p; };
const at = (p) => p.evaluate(() => { const e = document.activeElement; if (e === document.body) return "BODY"; const row = e.closest("li,tr"); return `${e.localName}|${e.getAttribute("href") ?? e.id ?? ""}|${e.localName === "summary" ? e.closest("section").dataset.key : row ? (row.dataset.key ?? row.querySelector(".stream")?.textContent) : ""}`; });
// everything the page says, but for the legend, which defines words
const claims = (p) => p.evaluate(() => [...document.querySelectorAll("main > *")].filter((e) => !e.matches(".legend")).map((e) => e.innerText).join("\n"));
const NOW = /[^\n]*(\bjust now\b|\bright now\b|\bnow\b|\d (min|h|days) ago|at the moment)[^\n]*/gi;

// ---- keyboard only ----
{ const p = await open("d/?state=busy", 1280, false); const press = (k) => p.keyboard.press(k);
  await press("Tab"); say("the first stop is the skip link", (await p.evaluate(() => document.activeElement.className)) === "skip");
  await press("Enter"); await press("Tab"); let n = 1; while ((await at(p)) !== "input|null|" && !(await p.evaluate(() => document.activeElement.id === "q")) && n < 20) { await press("Tab"); n++; }
  say("skip link, then the search", n < 20, `${n} presses of Tab after it`);
  await p.keyboard.type("deseq2"); say("matches are told", /package/.test(await p.textContent("#found")), await p.textContent("#found"));
  await press("Enter"); await p.waitForURL(/package=DESeq2/); say("Enter opens the package", (await p.textContent("h1")) === "DESeq2");
  for (let i = 0; i < 60 && !(await p.evaluate(() => document.activeElement.localName === "summary")); i++) await press("Tab");
  await press("Space"); say("Space opens 'Earlier builds'", await p.evaluate(() => document.activeElement.localName === "summary" && document.activeElement.parentElement.open));
  await p.context().close(); }
for (const path of ["d/?state=trouble", "d/?state=release", "d/?state=trouble&package=toySpotLite", "d/?state=trouble&show=held"]) for (const width of [1280, 390]) {
  const p = await open(path, width); await p.evaluate(() => document.querySelector("#pause").click()); const total = await p.evaluate(() => [...document.querySelectorAll("a[href],button,input:not([type=hidden]),summary")].filter((e) => e.checkVisibility()).length);
  const seen = new Set(); let last = -1, back = 0, plain = 0, hidden = 0;
  for (let i = 0; i < total + 5; i++) { await p.keyboard.press("Tab"); const x = await p.evaluate(() => { const e = document.activeElement; if (e === document.body) return null; const r = e.getBoundingClientRect(), s = getComputedStyle(e); return { i: [...document.querySelectorAll("a[href],button,input,summary,main")].indexOf(e), outline: s.outlineStyle !== "none" && parseFloat(s.outlineWidth) >= 2, inView: r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth }; });
    if (!x || seen.has(x.i)) break; if (x.i < last) back++; last = x.i; seen.add(x.i); plain += !x.outline; hidden += !x.inView; }
  say(`Tab reaches everything, in order, visibly: ${path} ${width}`, seen.size === total && !back && !plain && !hidden, `${seen.size} of ${total}; ${plain} without outline, ${hidden} out of view`); await p.context().close(); }

// ---- focus across redraws: every stop of the page in turn, two minutes each ----
for (const path of ["d/?state=busy", "d/?state=release", "d/?state=trouble", "d/?state=quiet", "d/?state=trouble&package=toySpotLite", "d/?state=release&show=finished", "d/?state=trouble&show=held"]) {
  const p = await open(path); const stops = await p.evaluate(() => [...document.querySelectorAll("main a[href],main button,main input:not([type=hidden]),main summary,#pause")].length);
  let same = 0, heading = 0; const lost = [];
  for (let i = 0; i < Math.min(stops, 60); i++) {
    const ok = await p.evaluate((i) => { const e = [...document.querySelectorAll("main a[href],main button,main input:not([type=hidden]),main summary,#pause")][i]; if (!e?.checkVisibility()) return false; e.focus(); return true; }, i); if (!ok) continue;
    const was = await at(p); await p.clock.runFor(120000); const is = await at(p);
    if (was === is) same++; else if (/^h[12]\|/.test(is) && !(await p.evaluate(([href, key]) => [...document.activeElement.closest("section").querySelectorAll("a")].some((a) => a.getAttribute("href") === href && (a.closest("li,tr")?.dataset.key ?? "") === key), was.split("|").slice(1)))) heading++; else lost.push(`${was} -> ${is}`);
  }
  say(`focus survives two minutes: ${path}`, !lost.length, `${same} kept, ${heading} went to the heading of the section because the row had left${lost.length ? "; " + lost.slice(0, 3).join("; ") : ""}`); await p.context().close(); }
{ const p = await open("d/?state=trouble"); await p.evaluate(() => { document.querySelector("#held a.package").focus(); }); const e = await p.evaluateHandle(() => document.activeElement); await p.clock.runFor(10000); say("it is the same element, not a copy", await p.evaluate((e) => e === document.activeElement, e)); await p.context().close(); }
// one package twice in a list: the review's case, with rows made for it
{ const p = await open("d/?state=release&show=finished"); const r = await p.evaluate(() => { const l = [...document.querySelectorAll("main .list a.package")]; const i = l.findIndex((a, i) => l.findIndex((x) => x.textContent === a.textContent) < i); if (i < 0) return null; l[i].focus(); return l[i].closest("tr").dataset.key; }); if (r) { await p.clock.runFor(10000); say("the second link of one package keeps the focus", (await at(p)).endsWith(r), r); } else console.log("     no package is twice in this list"); await p.context().close(); }
{ const p = await open("d/?state=trouble&package=toySpotLite"); await p.locator("summary").nth(1).focus(); await p.keyboard.press("Space"); await p.clock.runFor(300000); say("'Earlier builds' stays open, with the focus, for five minutes", (await at(p)) === "summary||release" && (await p.locator("details").nth(1).evaluate((d) => d.open)) && !(await p.locator("details").nth(0).evaluate((d) => d.open)), await at(p)); await p.context().close(); }
for (const d of ["a", "b", "c", "d"]) { const p = await open(d + "/?state=busy"); await p.focus("#q"); await p.keyboard.type("lim"); await p.clock.runFor(120000); await p.keyboard.type("ma"); say(`typing survives two minutes: ${d}`, (await p.inputValue("#q")) === "limma" && (await p.evaluate(() => document.activeElement.id)) === "q"); await p.context().close(); }

// ---- the connection ----
for (const path of ["d/?state=trouble", "d/?state=busy", "d/?state=busy&package=toySpotLite", "d/?state=release&package=limma", "d/?state=release&show=finished"]) {
  const p = await open(path); await p.clock.runFor(60000); await p.locator("main a").last().focus(); const f = await at(p); const live = await p.textContent("#fresh-text");
  await p.context().setOffline(true); await p.waitForFunction(() => document.documentElement.dataset.link === "lost"); await p.clock.runFor(180000);
  const banner = await p.textContent("#fresh-text"), said = await p.textContent("#announce"), words = (await claims(p)).match(NOW) ?? [];
  say(`lost: ${path}`, /Connection lost.* 3 min ago/.test(banner) && /Connection lost/.test(said) && !words.length && (await at(p)) === f, `${banner} ${words.slice(0, 3).join(" | ")}`);
  const frozen = await p.innerText("main"); await p.clock.runFor(120000); say("  nothing in it moves while it is lost", frozen === (await p.innerText("main")));
  await p.context().setOffline(false); await p.waitForFunction(() => document.documentElement.dataset.link === "live"); await p.clock.runFor(5000);
  const drift = await p.evaluate(() => { const [h, m, s] = document.querySelector("#fresh-text").textContent.match(/(\d+):(\d+):(\d+)/).slice(1).map(Number); const n = new Date(); return n.getHours() * 3600 + n.getMinutes() * 60 + n.getSeconds() - (h * 3600 + m * 60 + s); });
  say("  back: live, up to date, announced, focus kept", drift >= 0 && drift <= 10 && (await p.textContent("#announce")) === "Connected again." && (await at(p)) === f, `${live} -> ${await p.textContent("#fresh-text")}`); await p.context().close(); }
for (const path of ["quiet", "busy", "release", "trouble", "quiet&builds=0", "trouble&show=held", "release&show=waiting", "trouble&cause=download", "trouble&show=undelivered", "quiet&package=limma", "trouble&package=toySpotLite", "release&package=limma"]) { const p = await open(`d/?state=${path}&link=lost`); const w = (await claims(p)).match(NOW) ?? []; say(`opened without a connection: ${path}`, !w.length, w.slice(0, 4).join(" | ")); await p.context().close(); }

for (const d of ["a", "b", "c", "d"]) { const p = await open(d + "/?state=busy&link=lost"); console.log(`     ${d}, lost: still says`, JSON.stringify([...new Set((await p.innerText("body")).match(/just now|right now|, now|building now/gi) ?? [])]), await p.textContent("#fresh-text")); await p.context().close(); }
{ const p = await open("d/?state=busy"); await p.clock.runFor(20000); await p.focus("#pause"); await p.keyboard.press("Enter"); const w = (await claims(p)).match(NOW) ?? [], t = await p.textContent("#fresh-text"); await p.clock.runFor(60000); say("paused: no 'now', nothing moves", !w.length && t === (await p.textContent("#fresh-text")), t); await p.keyboard.press("Enter"); say("goes on", /^Live/.test(await p.textContent("#fresh-text")) && (await at(p)).startsWith("button")); await p.context().close(); }

{ const p = await open("d/?state=release", 1280, false); const long = await p.evaluate(() => new Promise((done) => { const l = []; new PerformanceObserver((x) => l.push(...x.getEntries().map((e) => Math.round(e.duration)))).observe({ type: "longtask" }); setTimeout(() => done(l), 21000); })); say("no redraw in 20 s blocks the page for 100 ms", long.every((ms) => ms < 100), `tasks over 50 ms: ${JSON.stringify(long)}`); await p.context().close(); }
// ---- a screen reader is not flooded ----
{ const p = await open("d/?state=release"); await p.evaluate(() => { window.said = 0; new MutationObserver((l) => (window.said += l.length)).observe(document.body, { subtree: true, childList: true, characterData: true }); window.told = 0; for (const e of document.querySelectorAll("[role=status],[aria-live]")) new MutationObserver((l) => (window.told += l.length)).observe(e, { subtree: true, childList: true, characterData: true }); }); await p.clock.runFor(600000); const x = await p.evaluate(() => [window.said, window.told]); say("ten minutes of release week", x[1] === 0, `${x[0]} changes of the page, ${x[1]} of them in a live region`); await p.context().close(); }
for (const w of [320, 390, 768, 1000, 1280]) for (const q of ["?state=quiet", "?state=busy", "?state=trouble", "?state=release", "?state=trouble&package=toySpotLite", "?state=release&show=waiting", "?show=all", "?state=trouble&show=held"]) { const p = await open("d/" + q, w); const x = await p.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth, ...[...document.querySelectorAll("main *")].filter((e) => e.checkVisibility() && !e.closest(".visually-hidden,thead")).map((e) => e.getBoundingClientRect().right)) - innerWidth); if (x > 1) say(`sideways ${w} ${q}`, false, x); await p.context().close(); }
for (const d of ["b", "d"]) { const row = []; for (const s of ["quiet", "busy", "release", "trouble"]) { const p = await open(`${d}/?state=${s}`, 390); row.push(await p.evaluate((s) => { const ribbon = document.querySelector("#ribbon").offsetHeight; return `${s} ${document.documentElement.scrollHeight} (search at ${Math.round(document.querySelector("#q").getBoundingClientRect().top + scrollY)}, bar of the mockup ${ribbon})`; }, s)); await p.context().close(); } console.log(`     ${d} at 390 px:`, row.join("; ")); }
await b.close(); console.log(bad ? `${bad} FAILED` : "all passed");
