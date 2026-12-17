// Smoke test for the GitHub Pages build. Builds dist/, serves it under the
// project subpath on a non-local host name (as github.io does), and checks
// that the interface starts in website mode. Run: npm run test:e2e
import http from "node:http";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join, extname } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const root = fileURLToPath(new URL("../../", import.meta.url));
const build = spawnSync(process.execPath, ["scripts/build-pages.js"], { cwd: root, encoding: "utf8" });
if (build.status !== 0) {
  console.log("✖ Pages build failed —", (build.stderr || build.stdout).trim().split("\n").pop());
  process.exit(1);
}
const dist = join(root, "dist");
const base = "/jarvis-local-assistant";
const types = { ".js": "text/javascript", ".css": "text/css", ".html": "text/html", ".jpg": "image/jpeg", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png" };
const server = http.createServer(async (req, res) => {
  const path = new URL(req.url, "http://x").pathname;
  if (!path.startsWith(base + "/")) return res.writeHead(404).end();
  let file = path.slice(base.length);
  if (file.endsWith("/")) file += "index.html";
  try {
    const body = await readFile(join(dist, file));
    res.writeHead(200, { "Content-Type": types[extname(file)] || "application/octet-stream" }).end(body);
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const port = server.address().port;

const browser = await chromium.launch({ headless: true, args: ["--host-resolver-rules=MAP pages.test 127.0.0.1"] });
const page = await browser.newPage();
const missing = [];
const errors = [];
page.on("response", (r) => r.status() === 404 && missing.push(r.url()));
page.on("pageerror", (e) => errors.push(e.message));
await page.route("https://tile.openstreetmap.org/**", (r) => r.abort());
const checks = [];
const check = (name, ok, detail = "") => {
  checks.push({ name, ok });
  console.log(ok ? "✔" : "✖", name, ok ? "" : "— " + detail);
};
await page.goto(`http://pages.test:${port}${base}/`);
await page.waitForFunction(() => document.body.dataset.state, null, { timeout: 8000 }).catch(() => {});
check("website starts (no missing files)", missing.length === 0, missing.join(", "));
check("interface script runs", Boolean(await page.evaluate(() => document.body.dataset.state)));
check("no script errors", errors.length === 0, errors.join(" | "));
check("first-run setup is not shown on the website", (await page.locator("#setup[open]").count()) === 0);
await page.evaluate(() => document.querySelector("#settings").showModal());
check("Settings explains what needs the Mac app", (await page.locator("#hosted-note").count()) === 1);
check("local-only settings are hidden", await page.locator("#tab-advanced").isHidden());
await page.evaluate(() => document.querySelector("#settings").close());
const mapLoaded = await page
  .evaluate(async () => {
    const src = [...document.scripts].find((s) => s.src.includes("app.js")).src.replace(/app\.js.*/, "map-ui.js");
    const { renderMap } = await import(src);
    const host = document.createElement("div");
    const content = document.createElement("div");
    host.append(content);
    document.body.append(host);
    renderMap({ title: "T", description: "", source: "https://www.openstreetmap.org/", lat: 13.7, lon: 100.5, bounds: [13.5, 14, 100.3, 100.8] }, { el: host, content });
    for (let i = 0; i < 80 && !host.querySelector(".leaflet-container"); i++) await new Promise((r) => setTimeout(r, 100));
    return Boolean(host.querySelector(".leaflet-container"));
  })
  .catch(() => false);
check("map library loads under the project subpath", mapLoaded);
await browser.close();
server.close();
const failed = checks.filter((c) => !c.ok).length;
console.log(`\nwebsite: ${checks.length - failed} passed, ${failed} failed`);
process.exitCode = failed ? 1 : 0;
