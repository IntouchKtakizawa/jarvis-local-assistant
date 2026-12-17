// Headless end-to-end journeys. Run: npm run test:e2e
// Starts a mock Ollama, then JARVIS with an isolated temporary data folder,
// drives headless Chromium (fake microphone), and writes a JSON report and
// screenshots to test/e2e/output/. Never opens a visible browser window.
import { spawn } from "node:child_process";
import { mkdtemp, rm, mkdir, writeFile, readdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { startMockOllama, startMockWhisper } from "./mock-ollama.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const out = join(root, "test/e2e/output");
await mkdir(out, { recursive: true });
const port = 3277;
const base = `http://127.0.0.1:${port}/`;
const dataDir = await mkdtemp(join(tmpdir(), "jarvis-e2e-"));
const mock = await startMockOllama();
const whisper = await startMockWhisper();

// Fake microphone input: a moment of room noise, ~1.6 s of "speech" (a tone at
// talking level), then a long pause. Chromium loops the file.
function voiceWav() {
  const rate = 16000;
  const parts = [[0.6, 0], [1.6, 0.3], [4, 0]];
  const total = parts.reduce((n, [s]) => n + Math.round(s * rate), 0);
  const buf = Buffer.alloc(44 + total * 2);
  buf.write("RIFF", 0); buf.writeUInt32LE(36 + total * 2, 4); buf.write("WAVE", 8); buf.write("fmt ", 12);
  buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22); buf.writeUInt32LE(rate, 24);
  buf.writeUInt32LE(rate * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34); buf.write("data", 36); buf.writeUInt32LE(total * 2, 40);
  let i = 0;
  for (const [seconds, amp] of parts)
    for (let n = 0; n < Math.round(seconds * rate); n++, i++) {
      const noise = (Math.random() - 0.5) * 0.004;
      const x = amp ? amp * Math.sin((2 * Math.PI * 220 * n) / rate) * (0.6 + 0.4 * Math.sin(n / 900)) : 0;
      buf.writeInt16LE(Math.round(Math.max(-1, Math.min(1, x + noise)) * 32767), 44 + i * 2);
    }
  return buf;
}
const fakeVoice = join(out, "fake-voice.wav");
await writeFile(fakeVoice, voiceWav());
const results = [];
const consoleErrors = [];
let server;

function startServer(env = {}) {
  return new Promise((resolve, reject) => {
    server = spawn(process.execPath, ["server/index.js"], {
      cwd: root,
      env: {
        ...process.env,
        PORT: String(port),
        AI_PROVIDER: "ollama",
        OLLAMA_URL: mock.url,
        OLLAMA_MODEL: "mock-small:latest",
        WHISPER_URL: whisper.url,
        JARVIS_DATA_DIR: dataDir,
        JARVIS_NO_OPEN: "1",
        ...env,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let log = "";
    server.stdout.on("data", (d) => {
      log += d;
      if (log.includes("→")) resolve();
    });
    server.stderr.on("data", (d) => (log += d));
    server.on("exit", (code) => code && reject(new Error("server exited: " + log)));
    setTimeout(() => reject(new Error("server start timeout: " + log)), 10000);
  });
}
async function stopServer() {
  if (!server || server.exitCode !== null) return;
  const done = new Promise((r) => server.once("exit", r));
  server.kill("SIGTERM");
  await done;
}
async function step(name, fn) {
  const started = Date.now();
  try {
    await fn();
    results.push({ name, status: "pass", ms: Date.now() - started });
    console.log("✔", name);
  } catch (e) {
    results.push({ name, status: "fail", ms: Date.now() - started, error: e.message.split("\n")[0] });
    console.log("✖", name, "—", e.message.split("\n")[0]);
    await page?.screenshot({ path: join(out, "fail-" + name.replace(/\W+/g, "-") + ".png") }).catch(() => {});
  }
}
const assert = (ok, message) => {
  if (!ok) throw new Error(message);
};

let page;
await startServer();
const browser = await chromium.launch({
  headless: true,
  args: [
    "--use-fake-device-for-media-stream",
    "--use-fake-ui-for-media-stream",
    `--use-file-for-fake-audio-capture=${fakeVoice}`,
    "--autoplay-policy=no-user-gesture-required",
    "--mute-audio",
  ],
});
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, permissions: ["microphone", "clipboard-read", "clipboard-write"] });
// Track every microphone stream so tests can prove the mic is released.
await context.addInitScript(() => {
  window.__streams = [];
  const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
  navigator.mediaDevices.getUserMedia = async (c) => {
    const stream = await original(c);
    window.__streams.push(stream);
    return stream;
  };
  window.__states = [];
  new MutationObserver(() => {
    const s = document.body.dataset.state;
    if (window.__states.at(-1) !== s) window.__states.push(s);
  }).observe(document, { subtree: true, attributes: true, attributeFilter: ["data-state"] });
});
page = await context.newPage();
page.on("console", (m) => m.type() === "error" && consoleErrors.push(m.text()));
page.on("pageerror", (e) => consoleErrors.push("pageerror: " + e.message));

const send = async (text) => {
  await page.fill("#prompt", text);
  await page.press("#prompt", "Enter");
};
const lastAssistant = () => page.locator(".message.assistant").last();
const waitIdle = () => page.waitForFunction(() => !document.querySelector("#stop") || document.querySelector("#stop").hidden, null, { timeout: 15000 });

await step("first run: setup wizard walks through every step and is remembered", async () => {
  await page.goto(base);
  const setup = page.locator("#setup");
  await setup.waitFor({ state: "visible", timeout: 10000 });
  const button = (name) => setup.getByRole("button", { name, exact: true });
  await setup.locator("input").first().fill("Robin");
  await button("Get started").click();
  await setup.getByText("JARVIS local service").waitFor();
  await button("Continue").click();
  await setup.getByText(/Connected — 2 models available/).waitFor({ timeout: 10000 });
  await button("Continue").click();
  await setup.getByRole("heading", { name: "Talk to JARVIS" }).waitFor();
  await button("Continue").click();
  await button("Send a test message").click();
  await setup.getByText(/It works\./).waitFor({ timeout: 10000 });
  await button("Continue").click();
  await button("Start using JARVIS").click();
  await setup.waitFor({ state: "hidden" });
  assert((await page.locator("#hero-welcome h1").innerText()).includes("Robin"), "greeting does not use the chosen name");
  await page.reload();
  await page.waitForFunction(() => document.body.dataset.connected === "true", null, { timeout: 10000 });
  await page.waitForTimeout(500);
  assert(!(await setup.isVisible()), "setup wizard reappeared after completion");
});

await step("app loads and connects to the local model", async () => {
  await page.waitForFunction(() => document.body.dataset.connected === "true", null, { timeout: 10000 });
});

for (const extra of (await import("./journeys.mjs")).journeys)
  await step(extra.name, () => extra.run({ page, send, lastAssistant, waitIdle, assert, mock, whisper, base, out, startServer, stopServer, dataDir, context }));

await page.setViewportSize({ width: 390, height: 844 });
await page.screenshot({ path: join(out, "mobile.png") });
await page.setViewportSize({ width: 1440, height: 900 });
await page.screenshot({ path: join(out, "desktop.png") });

const report = {
  ranAt: new Date().toISOString(),
  browser: "chromium (headless) " + browser.version(),
  passed: results.filter((r) => r.status === "pass").length,
  failed: results.filter((r) => r.status === "fail").length,
  results,
  consoleErrors,
};
await writeFile(join(out, "report.json"), JSON.stringify(report, null, 2));
await browser.close();
await stopServer();
mock.server.close();
whisper.server.close();
await rm(dataDir, { recursive: true, force: true });
console.log(`\n${report.passed} passed, ${report.failed} failed, ${consoleErrors.length} console errors`);
if (consoleErrors.length) console.log(consoleErrors.slice(0, 10).join("\n"));
process.exitCode = report.failed ? 1 : 0;
