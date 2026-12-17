// System health checks for the Diagnostics centre and first-run setup.
// Every check has a short timeout and reports a plain-language status and a
// suggested fix. Nothing here reads conversation content or credentials.
import { access, constants, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import os from "node:os";

const withTimeout = (promise, ms, fallback) =>
  Promise.race([promise, new Promise((r) => setTimeout(() => r(fallback), ms))]);

async function folderSize(dir) {
  let total = 0;
  try {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const p = join(dir, entry.name);
      total += entry.isDirectory() ? await folderSize(p) : (await stat(p)).size;
    }
  } catch {}
  return total;
}

export async function ollamaInstalled(env = process.env) {
  for (const p of [
    env.OLLAMA_BIN,
    "/opt/homebrew/bin/ollama",
    "/usr/local/bin/ollama",
    "/Applications/Ollama.app",
  ].filter(Boolean)) {
    try {
      await access(p, constants.F_OK);
      return true;
    } catch {}
  }
  return false;
}

export async function ollamaRunning(url, fetcher = fetch) {
  try {
    const r = await fetcher(`${url}/api/version`, { signal: AbortSignal.timeout(1200) });
    return r.ok ? (await r.json()).version || "running" : null;
  } catch {
    return null;
  }
}

export async function runDiagnostics(ctx) {
  const { version, dataDir, settings, auth, providerStatus, speech, tts, fetcher = fetch } = ctx;
  const s = settings.get();
  const check = (id, label, status, detail, fix = "") => ({ id, label, status, detail, fix });
  const results = [];
  results.push(
    check("backend", "JARVIS local service", "ok", `Running · version ${version} · Node ${process.version}`),
  );

  const [providerResult, internet, speechStatus, ttsOk, ollama, storage] = await Promise.all([
    withTimeout(providerStatus(), 8000, { error: "Timed out" }),
    withTimeout(
      fetcher("https://www.wikipedia.org/", { method: "HEAD", signal: AbortSignal.timeout(4000) })
        .then((r) => r.status < 500)
        .catch(() => false),
      5000,
      false,
    ),
    withTimeout(speech.status(), 4000, null),
    withTimeout(tts(), 3000, false),
    Promise.all([ollamaInstalled(), ollamaRunning(s.ollamaUrl, fetcher)]),
    (async () => {
      try {
        await access(dataDir, constants.W_OK);
        return { writable: true, bytes: await folderSize(dataDir) };
      } catch {
        return { writable: false, bytes: 0 };
      }
    })(),
  ]);

  if (s.provider === "chatgpt") {
    const a = await auth.status();
    results.push(
      a.signedIn && a.planEnabled
        ? check("auth", "ChatGPT sign-in", "ok", "Signed in · plan usage enabled")
        : a.signedIn
          ? check("auth", "ChatGPT sign-in", "warn", "Signed in, but plan usage wasn’t granted.", "Sign in again and allow plan usage.")
          : check("auth", "ChatGPT sign-in", "error", "Not signed in.", "Open Settings → AI connection and choose Continue with ChatGPT."),
    );
  } else {
    results.push(
      ollama[1]
        ? check("auth", "Local model service (Ollama)", "ok", `Running · Ollama ${ollama[1]}`)
        : ollama[0]
          ? check("auth", "Local model service (Ollama)", "error", "Ollama is installed but not running.", "Open the Ollama app, then press Reconnect.")
          : check("auth", "Local model service (Ollama)", "error", "Ollama isn’t installed.", "Install Ollama from ollama.com, or switch to ChatGPT in Settings."),
    );
  }
  const models = providerResult?.models || [];
  results.push(
    providerResult?.error
      ? check("provider", "AI connection", "error", providerResult.error, "Press Reconnect. If it persists, see the fix above.")
      : models.length
        ? check("provider", "AI connection", "ok", `${models.length} model${models.length === 1 ? "" : "s"} available`)
        : check("provider", "AI connection", "error", "No models are available yet.", s.provider === "ollama" ? "Download a model in Ollama (for example: qwen2.5:3b)." : "Sign in to ChatGPT."),
  );
  results.push(
    check(
      "models",
      "Available models",
      models.length ? "ok" : "off",
      models.length ? models.slice(0, 6).map((m) => m.name).join(", ") + (models.length > 6 ? "…" : "") : "None",
    ),
  );
  results.push(
    check(
      "microphone",
      "Microphone",
      "info",
      "Checked in your browser — use Test microphone.",
    ),
  );
  if (!speechStatus)
    results.push(check("stt", "Speech recognition", "warn", "Status check timed out."));
  else if (speechStatus.running)
    results.push(check("stt", "Speech recognition", "ok", `Running${speechStatus.managed ? " (started by JARVIS)" : ""} · ${speechStatus.selected || "external model"}`));
  else if (!speechStatus.binary)
    results.push(check("stt", "Speech recognition", "warn", "whisper.cpp isn’t installed.", "Optional: install it with Homebrew (brew install whisper-cpp) to talk to JARVIS."));
  else if (!speechStatus.selected)
    results.push(check("stt", "Speech recognition", "warn", "No speech model downloaded.", "Settings → Microphone → Download speech model."));
  else
    results.push(check("stt", "Speech recognition", "ok", `Ready · starts when you use the microphone (${speechStatus.selected})`));
  results.push(
    ttsOk
      ? check("tts", "Speech synthesis", "ok", `On this computer · voice ${s.ttsVoice}`)
      : check("tts", "Speech synthesis", "warn", "No local voice is configured.", "Voice replies need macOS, or Piper on other systems."),
  );
  results.push(
    internet
      ? check("internet", "Internet", "ok", "Online")
      : check("internet", "Internet", "warn", "No internet connection detected.", "Web search, weather and maps need internet. Local models still work."),
  );
  results.push(
    storage.writable
      ? check("storage", "Local storage", "ok", `${(storage.bytes / 1048576).toFixed(1)} MB used in your private data folder`)
      : check("storage", "Local storage", "error", "The data folder can’t be written.", "Check that the JARVIS folder isn’t read-only."),
  );
  return {
    ranAt: new Date().toISOString(),
    version,
    platform: `${process.platform} ${process.arch} · ${os.release()}`,
    memoryGB: Math.round(os.totalmem() / 1073741824),
    results,
  };
}

// Text suitable for sharing when asking for help. Removes credentials, e-mail
// addresses, account ids and home-folder paths; never includes conversations.
export function sanitizedReport(report, extra = {}) {
  const lines = [
    "JARVIS diagnostic report",
    `Generated: ${report.ranAt}`,
    `Version: ${report.version}`,
    `Platform: ${report.platform} · ${report.memoryGB} GB RAM`,
    `Provider: ${extra.provider || "?"}`,
    "",
    ...report.results.map((r) => `[${r.status.toUpperCase()}] ${r.label}: ${r.detail}${r.fix ? ` — Fix: ${r.fix}` : ""}`),
  ];
  if (extra.recentErrors?.length) lines.push("", "Recent request errors (codes only):", ...extra.recentErrors.map((e) => "- " + e));
  return redact(lines.join("\n"));
}

export function redact(text) {
  return String(text)
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[email]")
    .replace(/\b(?:sk|rt|eyJ)[A-Za-z0-9_\-.]{16,}/g, "[secret]")
    .replace(/Bearer\s+\S+/gi, "Bearer [secret]")
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "[id]")
    .replace(new RegExp(os.homedir().replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "g"), "~");
}
