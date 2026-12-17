// Measures what the browser downloads and how long the first screen takes,
// for a JARVIS checkout. Usage: node scripts/measure-page.mjs [checkoutDir] [label]
// Starts that checkout's server on port 3298 (signed out), loads the page in
// headless Chromium five times and reports medians.
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const dir = resolve(process.argv[2] || fileURLToPath(new URL("..", import.meta.url)));
const label = process.argv[3] || "run";
const port = 3298;
const data = await mkdtemp(join(tmpdir(), "jarvis-measure-"));
const server = spawn(process.execPath, ["server/index.js"], {
  cwd: dir,
  env: { ...process.env, PORT: String(port), JARVIS_NO_OPEN: "1", JARVIS_DATA_DIR: data, AI_PROVIDER: "chatgpt" },
  stdio: ["ignore", "pipe", "pipe"],
});
await new Promise((ok, fail) => {
  server.stdout.on("data", (d) => String(d).includes("→") && ok());
  setTimeout(() => fail(new Error("server did not start")), 10000);
});
const browser = await chromium.launch({ headless: true });
const runs = [];
for (let i = 0; i < 6; i++) {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: "load" });
  await page.waitForTimeout(800);
  const t = await page.evaluate(() => {
    const n = performance.getEntriesByType("navigation")[0];
    const r = performance.getEntriesByType("resource");
    return {
      dcl: n.domContentLoadedEventEnd,
      load: n.loadEventEnd,
      requests: r.length + 1,
      bytes: n.decodedBodySize + r.reduce((sum, e) => sum + e.decodedBodySize, 0),
      scriptBytes: r.filter((e) => e.initiatorType === "script" || e.name.endsWith(".js")).reduce((sum, e) => sum + e.decodedBodySize, 0),
    };
  });
  if (i) runs.push(t); // first run warms caches
  await context.close();
}
await browser.close();
server.kill();
await rm(data, { recursive: true, force: true });
const median = (k) => runs.map((r) => r[k]).sort((a, b) => a - b)[Math.floor(runs.length / 2)];
console.log(JSON.stringify({ label, startupKB: Math.round(median("bytes") / 1024), scriptKB: Math.round(median("scriptBytes") / 1024), requests: median("requests"), domContentLoadedMs: Math.round(median("dcl")), loadMs: Math.round(median("load")) }));
