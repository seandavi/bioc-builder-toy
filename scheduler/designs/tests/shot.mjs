process.env.PLAYWRIGHT_BROWSERS_PATH ??= "/data/davsean/tmp/designs/browsers";
// usage: node shot.mjs <out dir> <name=query@width[:dark]> ...
const { chromium } = await import("/data/davsean/tmp/designs/pw/node_modules/playwright/index.mjs");
const [out, ...items] = process.argv.slice(2);
const b = await chromium.launch();
for (const item of items) {
  const [, name, path, width, dark] = item.match(/^([^=]+)=(.*)@(\d+)(:dark)?$/);
  const c = await b.newContext({ viewport: { width: +width, height: 900 }, colorScheme: dark ? "dark" : "light", reducedMotion: "reduce" });
  const p = await c.newPage();
  p.on("console", (m) => { if (["error", "warning"].includes(m.type())) console.log(name, m.type(), m.text()); });
  p.on("pageerror", (e) => console.log(name, "ERROR", e.stack));
  p.on("request", (r) => { if (!r.url().startsWith("http://127.0.0.1:8790")&&!r.url().startsWith("data:")) console.log(name, "EXTERNAL", r.url()); });
  await p.goto("http://127.0.0.1:8790/" + path); await p.waitForTimeout(400);
  const over = await p.evaluate(() => { const w = document.documentElement.clientWidth; const bad = [...document.querySelectorAll("body *")].filter((e) => { const r = e.getBoundingClientRect(); return r.width && (r.right > w + 1 || r.left < -1) && getComputedStyle(e).position !== "absolute" && !e.closest(".visually-hidden"); }); return { sw: document.documentElement.scrollWidth, bw: document.body.scrollWidth, w, h: document.documentElement.scrollHeight, bad: bad.slice(0, 5).map((e) => e.tagName + "." + e.className) }; });
  console.log(name, JSON.stringify(over));
  await p.screenshot({ path: `${out}/${name}.png`, fullPage: true });
  await c.close();
}
await b.close();
