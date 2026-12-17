// Manages local speech recognition (whisper.cpp's whisper-server).
// The recogniser is started only when voice is used, and stopped after a
// period of inactivity so it doesn't hold memory on small machines.
// An externally started whisper-server at WHISPER_URL is used as-is.
import { spawn } from "node:child_process";
import { access, constants, mkdir, open, readdir, rename, rm, stat } from "node:fs/promises";
import { createWriteStream } from "node:fs";
import { join, delimiter } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { SPEECH_MODELS } from "./settings.js";

const MODEL_SOURCE = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/";

export class SpeechError extends Error {
  constructor(message, code, status = 503) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

async function executable(path) {
  try {
    await access(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export class SpeechService {
  constructor({ url, modelsDir, settings, env = process.env, fetcher = fetch, catalogue = SPEECH_MODELS, source = MODEL_SOURCE }) {
    this.catalogue = catalogue; // overridable for tests
    this.source = source;
    this.url = url;
    this.port = Number(new URL(url).port || 80);
    this.modelsDir = modelsDir;
    this.settings = settings;
    this.env = env;
    this.fetch = fetcher;
    this.child = null;
    this.starting = null;
    this.idle = null;
    this.download = null;
    this.lastError = null;
  }
  async binary() {
    const candidates = [
      this.env.WHISPER_BIN,
      "/opt/homebrew/bin/whisper-server",
      "/usr/local/bin/whisper-server",
      ...(this.env.PATH || "").split(delimiter).map((d) => d && join(d, "whisper-server")),
    ].filter(Boolean);
    for (const c of candidates) if (await executable(c)) return c;
    return null;
  }
  async models() {
    try {
      const names = (await readdir(this.modelsDir)).filter((n) => /^ggml-.+\.bin$/.test(n));
      return Promise.all(
        names.map(async (name) => ({
          name,
          label: this.catalogue[name]?.label || name,
          mb: Math.round((await stat(join(this.modelsDir, name))).size / 1048576),
        })),
      );
    } catch {
      return [];
    }
  }
  async selectedModel() {
    const installed = await this.models();
    const wanted = this.settings.get().speechModel;
    return (
      installed.find((m) => m.name === wanted) ||
      installed.find((m) => m.name === "ggml-base.en.bin") ||
      installed[0] ||
      null
    );
  }
  async reachable(timeout = 800) {
    try {
      const r = await this.fetch(this.url, { signal: AbortSignal.timeout(timeout) });
      await r.body?.cancel();
      return r.ok;
    } catch {
      return false;
    }
  }
  async status() {
    const [binary, models, running] = await Promise.all([
      this.binary(),
      this.models(),
      this.reachable(),
    ]);
    const selected = await this.selectedModel();
    return {
      ready: running || Boolean(binary && selected),
      running,
      managed: Boolean(this.child),
      starting: Boolean(this.starting),
      binary: Boolean(binary),
      models,
      selected: selected?.name || null,
      download: this.download && { ...this.download, controller: undefined },
      error: this.lastError,
      catalogue: Object.entries(this.catalogue).map(([name, m]) => ({ name, ...m })),
    };
  }
  // Starts whisper-server if needed. Resolves once it answers HTTP.
  async ensure() {
    if (await this.reachable()) return this.touch();
    if (this.starting) return this.starting;
    this.starting = (async () => {
      const binary = await this.binary();
      if (!binary)
        throw new SpeechError(
          "Speech recognition isn’t installed on this computer. Open Settings → Microphone for setup steps.",
          "stt_not_installed",
        );
      const model = await this.selectedModel();
      if (!model)
        throw new SpeechError(
          "No speech model is downloaded yet. Open Settings → Microphone and download one.",
          "stt_model_missing",
        );
      const english = model.name.includes(".en.");
      const child = spawn(
        binary,
        ["--host", "127.0.0.1", "--port", String(this.port), "-m", join(this.modelsDir, model.name), "-l", english ? "en" : "auto"],
        { stdio: ["ignore", "ignore", "pipe"] },
      );
      let stderr = "";
      child.stderr.on("data", (d) => (stderr = (stderr + d).slice(-2000)));
      child.on("exit", () => {
        if (this.child === child) this.child = null;
      });
      this.child = child;
      for (let i = 0; i < 120; i++) {
        if (child.exitCode !== null)
          throw new SpeechError(
            "Speech recognition failed to start. " + (stderr.split("\n").filter(Boolean).pop() || ""),
            "stt_start_failed",
          );
        if (await this.reachable(500)) {
          this.lastError = null;
          return this.touch();
        }
        await new Promise((r) => setTimeout(r, 250));
      }
      child.kill();
      throw new SpeechError("Speech recognition took too long to start.", "stt_start_timeout");
    })()
      .catch((e) => {
        this.lastError = e.message;
        throw e;
      })
      .finally(() => {
        this.starting = null;
      });
    return this.starting;
  }
  touch() {
    clearTimeout(this.idle);
    const minutes = this.settings.get().speechIdleMinutes;
    if (this.child && minutes > 0)
      this.idle = setTimeout(() => this.stop(), minutes * 60000).unref();
  }
  stop() {
    clearTimeout(this.idle);
    this.child?.kill("SIGTERM");
    this.child = null;
  }
  async restart() {
    this.stop();
    await new Promise((r) => setTimeout(r, 300));
    return this.ensure();
  }
  // Downloads one of the known models from the whisper.cpp model repository.
  startDownload(name) {
    const info = this.catalogue[name];
    if (!info) throw new SpeechError("Unknown speech model.", "invalid_model", 400);
    if (this.download?.state === "downloading")
      throw new SpeechError("A download is already running.", "busy", 409);
    const controller = new AbortController();
    const job = (this.download = { name, state: "downloading", received: 0, total: info.mb * 1048576, controller });
    (async () => {
      await mkdir(this.modelsDir, { recursive: true });
      const partial = join(this.modelsDir, name + ".partial");
      try {
        const r = await this.fetch(this.source + name, { signal: controller.signal, redirect: "follow" });
        if (!r.ok) throw new Error(`Download failed (${r.status}).`);
        job.total = Number(r.headers.get("content-length")) || job.total;
        const body = Readable.fromWeb(r.body);
        body.on("data", (c) => (job.received += c.length));
        await pipeline(body, createWriteStream(partial));
        // ggml model files start with the magic bytes "lmgg".
        const fh = await open(partial, "r");
        const head = Buffer.alloc(4);
        await fh.read(head, 0, 4, 0);
        await fh.close();
        const size = (await stat(partial)).size;
        if (head.toString("latin1") !== "lmgg" || size < info.mb * 0.9 * 1048576)
          throw new Error("The downloaded file isn’t a valid speech model.");
        await rename(partial, join(this.modelsDir, name));
        job.state = "done";
        await this.settings.update({ speechModel: name });
        if (this.child) await this.restart().catch(() => {});
      } catch (e) {
        await rm(partial, { force: true });
        job.state = controller.signal.aborted ? "cancelled" : "failed";
        job.error = controller.signal.aborted ? null : e.message;
      }
    })();
    return { ...job, controller: undefined };
  }
  cancelDownload() {
    this.download?.controller?.abort();
  }
}
