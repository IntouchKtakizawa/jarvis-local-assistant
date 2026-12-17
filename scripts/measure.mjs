// Reproducible performance baseline: node scripts/measure.mjs [label]
// Starts the server on a spare port, measures cold start, /api/status latency,
// server RSS and shipped asset bytes. Does not sign in or send prompts.
import { spawn, execFileSync } from "node:child_process";
import { readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const root = fileURLToPath(new URL("..", import.meta.url));
const port = 3299;
const t0 = performance.now();
const child = spawn(process.execPath, ["server/index.js"], {
  cwd: root,
  env: { ...process.env, PORT: String(port), JARVIS_NO_OPEN: "1" },
  stdio: ["ignore", "pipe", "pipe"],
});
await new Promise((resolve, reject) => {
  child.stdout.on("data", (d) => d.toString().includes("→") && resolve());
  child.on("exit", (c) => reject(new Error("server exited " + c)));
  setTimeout(() => reject(new Error("start timeout")), 15000);
});
const cold = performance.now() - t0;
const headers = { Host: `127.0.0.1:${port}` };
const lat = [];
for (let i = 0; i < 5; i++) {
  const s = performance.now();
  await (await fetch(`http://127.0.0.1:${port}/api/status`, { headers })).text();
  lat.push(performance.now() - s);
}
const rss = Number(execFileSync("ps", ["-o", "rss=", "-p", String(child.pid)]).toString().trim());
child.kill("SIGTERM");
let js = 0, css = 0;
for (const f of readdirSync(join(root, "public"))) {
  const size = statSync(join(root, "public", f)).size;
  if (f.endsWith(".js")) js += size;
  if (f.endsWith(".css")) css += size;
}
const median = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
console.log(JSON.stringify({
  label: process.argv[2] || "run",
  node: process.version,
  coldStartMs: Math.round(cold),
  statusMedianMs: Math.round(median(lat)),
  statusFirstMs: Math.round(lat[0]),
  serverRssMB: Math.round(rss / 1024),
  publicJsKB: Math.round(js / 1024),
  publicCssKB: Math.round(css / 1024),
}));
