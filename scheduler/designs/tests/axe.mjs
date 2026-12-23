process.env.PLAYWRIGHT_BROWSERS_PATH ??= "/data/davsean/tmp/designs/browsers";
import fs from "node:fs";
const { chromium } = await import("/data/davsean/tmp/designs/pw/node_modules/playwright/index.mjs");
const axe = fs.readFileSync("/data/davsean/tmp/designs/pw/node_modules/axe-core/axe.min.js", "utf8");
const pages = [["index", ""], ["outside", "outside.html?to=x"]];
for (const d of ["a", "b", "c", "d"]) {
  for (const st of ["quiet", "busy", "release", "trouble"]) pages.push([`${d}-${st}`, `${d}/?state=${st}`]);
  pages.push([`${d}-empty`, `${d}/?state=quiet&builds=0`], [`${d}-lost`, `${d}/?state=busy&link=lost`], [`${d}-package`, `${d}/?state=trouble&package=toySpotLite`], [`${d}-package-quiet`, `${d}/?state=quiet&package=limma`], [`${d}-unknown`, `${d}/?state=quiet&package=deseqq`], [`${d}-cause`, `${d}/?state=trouble&cause=download`], [`${d}-line`, `${d}/?state=release&show=waiting&page=2`]);
}
pages.push(["d-held", "d/?state=trouble&show=held"], ["d-all", "d/?show=all&letter=D"], ["d-devel", "d/?state=release&show=failed&stream=devel"], ["d-macs", "d/?state=busy&show=macs"], ["d-waiting-package", "d/?state=release&package=limma"], ["d-lost-package", "d/?state=trouble&package=toySpotLite&link=lost"], ["d-lost-trouble", "d/?state=trouble&link=lost"]);
pages.push(["a-macos", "a/?state=busy&platform=macos"], ["b-all", "b/?show=all&letter=D"], ["b-devel", "b/?state=release&show=failed&stream=devel"], ["c-step", "c/?state=busy&step=macos&min=15&max=30"], ["c-broke", "c/?state=trouble&broke=windows&whose=other"], ["c-turn", "c/?state=release&step=turn&min=360"]);
const b = await chromium.launch(); let bad = 0, n = 0, incomplete = {}, passes = new Set(); const all = [];
for (const [name, path] of pages) for (const width of [1280, 390]) for (const colorScheme of ["light", "dark"]) {
  const c = await b.newContext({ viewport: { width, height: 900 }, colorScheme }); const p = await c.newPage();
  const errs = []; p.on("pageerror", (e) => errs.push(e.message)); p.on("console", (m) => m.type() === "error" && errs.push(m.text())); p.on("request", (r) => /^(http:\/\/127.0.0.1:8790|data:)/.test(r.url()) || errs.push("EXTERNAL " + r.url()));
  await p.goto("http://127.0.0.1:8790/" + path); await p.waitForTimeout(150); await p.evaluate(axe);
  const r = await p.evaluate(() => axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] }, rules: { "target-size": { enabled: true } } }));
  const over = await p.evaluate(() => { const w = innerWidth; return [document.documentElement.scrollWidth, document.body.scrollWidth].some((x) => x > w); });
  n++; all.push({ name, width, colorScheme, violations: r.violations.map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.map((x) => x.html.slice(0, 200)) })), incomplete: r.incomplete.map((v) => [v.id, v.nodes.length, v.nodes[0].html.slice(0,200), v.nodes[0].any[0]?.message]), passed: r.passes.map((x) => x.id) });
  r.passes.forEach((x) => passes.add(x.id)); r.incomplete.forEach((v) => (incomplete[v.id] = (incomplete[v.id] ?? 0) + v.nodes.length));
  if (over || errs.length) { console.log(name, width, colorScheme, over ? "SIDEWAYS" : "", errs); bad++; }
  for (const v of r.violations) { bad++; console.log(name, width, colorScheme, v.id, v.impact, v.nodes.length, v.nodes[0].html.slice(0, 160), v.nodes[0].failureSummary?.slice(0, 300)); }
  await c.close();
}
await b.close(); fs.writeFileSync("/data/davsean/tmp/designs/axe-results.json", JSON.stringify(all, null, 1));
console.log(n, "page views,", bad, "problems; to check by hand:", incomplete, "; rules passed:", passes.size);
