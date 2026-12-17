// One-step launcher used by Start-JARVIS.command and `npm run app`.
// Uses only Node built-ins so it can run before dependencies are installed.
// 1. checks the Node.js version, 2. installs dependencies on first run,
// 3. reuses a JARVIS that is already running, or starts one,
// 4. opens the app in the default browser (set JARVIS_NO_OPEN=1 to skip).
import { spawn, spawnSync } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const root = fileURLToPath(new URL("..", import.meta.url));
// Read .env the same way the server does, so a custom PORT is honoured here too.
if (existsSync(join(root, ".env")) && typeof process.loadEnvFile === "function") {
  try {
    process.loadEnvFile(join(root, ".env"));
  } catch {}
}
const port = Number(process.env.PORT || 3210);
const url = `http://127.0.0.1:${port}/`;
const say = (text) => console.log(`\n  ${text}`);

function fail(text) {
  say(text);
  process.exitCode = 1;
}

const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 22 || (major === 22 && minor < 9)) {
  fail(
    `JARVIS needs Node.js 22.9 or newer (this Mac has ${process.version}).\n` +
      "  Download the LTS installer from https://nodejs.org/ and run this launcher again.",
  );
} else {
  await main();
}

async function running() {
  try {
    const r = await fetch(url + "api/status", {
      headers: { Host: `127.0.0.1:${port}` },
      signal: AbortSignal.timeout(1500),
    });
    return r.ok;
  } catch {
    return false;
  }
}

function needsInstall() {
  const modules = join(root, "node_modules");
  if (!existsSync(join(modules, "jose")) || !existsSync(join(modules, "marked")))
    return true;
  const lock = join(root, "package-lock.json"),
    stamp = join(modules, ".package-lock.json");
  return existsSync(lock) && existsSync(stamp)
    ? statSync(lock).mtimeMs > statSync(stamp).mtimeMs
    : false;
}

function openBrowser() {
  if (process.env.JARVIS_NO_OPEN === "1") return;
  const [command, args] =
    process.platform === "darwin"
      ? ["open", [url]]
      : process.platform === "win32"
        ? ["cmd", ["/c", "start", "", url]]
        : ["xdg-open", [url]];
  const child = spawn(command, args, { stdio: "ignore", detached: true });
  child.on("error", () => say(`Open ${url} in your browser.`));
  child.unref();
}

async function main() {
  if (await running()) {
    say(`JARVIS is already running → ${url}`);
    openBrowser();
    return;
  }
  if (needsInstall()) {
    say("First start: installing JARVIS components (about a minute)…");
    const npm = process.platform === "win32" ? "npm.cmd" : "npm";
    const result = spawnSync(
      npm,
      ["ci", "--omit=dev", "--no-audit", "--no-fund"],
      { cwd: root, stdio: "inherit" },
    );
    if (result.status !== 0)
      return fail(
        "Installing components failed. Check your internet connection and run the launcher again.",
      );
  }
  const server = spawn(
    process.execPath,
    ["--env-file-if-exists=.env", "server/index.js"],
    { cwd: root, stdio: ["ignore", "inherit", "inherit"] },
  );
  for (const signal of ["SIGINT", "SIGTERM"])
    process.on(signal, () => server.kill(signal));
  server.on("exit", (code) => {
    if (code && code !== 0)
      say(
        "JARVIS stopped unexpectedly. If another copy is already running, close it and try again.",
      );
    process.exit(code ?? 0);
  });
  for (let i = 0; i < 60; i++) {
    if (await running()) {
      say(`JARVIS is ready → ${url}`);
      say("Keep this window open while you use JARVIS. Close it to stop.");
      openBrowser();
      return;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  say(`JARVIS is taking a while to start. Open ${url} when it is ready.`);
}
