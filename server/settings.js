// App-level settings chosen in the interface (provider, voice, speech model…).
// Stored in <data>/settings.json. Environment variables provide the defaults,
// so existing .env setups keep working until the user changes something.
import { mkdir, readFile, writeFile, rename } from "node:fs/promises";
import { dirname } from "node:path";
import { randomUUID } from "node:crypto";

const clampNumber = (v, min, max, fallback) =>
  Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback;

// Approximate sizes from the whisper.cpp model table; used for display and as
// a lower bound when checking a finished download.
export const SPEECH_MODELS = {
  "ggml-tiny.en.bin": { label: "Fast (tiny, English)", mb: 75 },
  "ggml-base.en.bin": { label: "Balanced (base, English) — recommended", mb: 142 },
  "ggml-small.en.bin": { label: "Accurate (small, English)", mb: 466 },
  "ggml-base.bin": { label: "Balanced (base, multilingual)", mb: 142 },
};

export function defaults(env = process.env) {
  return {
    provider: ["chatgpt", "ollama"].includes(env.AI_PROVIDER) ? env.AI_PROVIDER : "chatgpt",
    ollamaUrl: env.OLLAMA_URL || "http://127.0.0.1:11434",
    ollamaModel: env.OLLAMA_MODEL || "",
    setupComplete: false,
    speechModel: "ggml-base.en.bin",
    speechIdleMinutes: 10,
    ttsVoice: env.MACOS_VOICE || "Daniel",
    ttsRate: 175,
    ollamaTemperature: null,
    ollamaContext: null,
  };
}

export function validate(patch, current) {
  const next = { ...current };
  if ("provider" in patch) {
    if (!["chatgpt", "ollama"].includes(patch.provider))
      throw new Error("Choose ChatGPT or a local model.");
    next.provider = patch.provider;
  }
  if ("ollamaUrl" in patch) {
    const u = new URL(String(patch.ollamaUrl));
    if (u.protocol !== "http:" || !["localhost", "127.0.0.1", "[::1]"].includes(u.hostname))
      throw new Error("The Ollama address must be on this computer (http://127.0.0.1:…).");
    next.ollamaUrl = u.origin;
  }
  if ("ollamaModel" in patch) {
    const m = String(patch.ollamaModel || "");
    if (m.length > 160 || /[\s"'`]/.test(m)) throw new Error("Invalid model name.");
    next.ollamaModel = m;
  }
  if ("setupComplete" in patch) next.setupComplete = Boolean(patch.setupComplete);
  if ("speechModel" in patch) {
    if (!SPEECH_MODELS[patch.speechModel]) throw new Error("Unknown speech model.");
    next.speechModel = patch.speechModel;
  }
  if ("speechIdleMinutes" in patch)
    next.speechIdleMinutes = clampNumber(Number(patch.speechIdleMinutes), 0, 120, 10);
  if ("ttsVoice" in patch) {
    const v = String(patch.ttsVoice || "");
    if (!/^[\p{L}\p{N} ()._-]{1,60}$/u.test(v)) throw new Error("Invalid voice name.");
    next.ttsVoice = v;
  }
  if ("ttsRate" in patch) next.ttsRate = clampNumber(Number(patch.ttsRate), 90, 320, 175);
  if ("ollamaTemperature" in patch)
    next.ollamaTemperature =
      patch.ollamaTemperature === null || patch.ollamaTemperature === ""
        ? null
        : clampNumber(Number(patch.ollamaTemperature), 0, 2, null);
  if ("ollamaContext" in patch)
    next.ollamaContext =
      patch.ollamaContext === null || patch.ollamaContext === ""
        ? null
        : Math.round(clampNumber(Number(patch.ollamaContext), 2048, 131072, 8192));
  return next;
}

export class AppSettings {
  constructor(file, env = process.env) {
    this.file = file;
    this.base = defaults(env);
    this.data = { ...this.base };
    this.queue = Promise.resolve();
  }
  async load() {
    await mkdir(dirname(this.file), { recursive: true, mode: 0o700 });
    try {
      const saved = JSON.parse(await readFile(this.file, "utf8"));
      // Re-validate so a hand-edited or damaged file can't inject bad values.
      let next = { ...this.base };
      for (const [key, value] of Object.entries(saved || {})) {
        try {
          next = validate({ [key]: value }, next);
        } catch {}
      }
      this.data = next;
    } catch (e) {
      if (e.code !== "ENOENT" && !(e instanceof SyntaxError)) throw e;
      this.data = { ...this.base };
    }
    return this.data;
  }
  get() {
    return { ...this.data };
  }
  update(patch) {
    this.queue = this.queue.then(async () => {
      this.data = validate(patch || {}, this.data);
      const tmp = `${this.file}.${randomUUID()}.tmp`;
      await writeFile(tmp, JSON.stringify(this.data, null, 2), { mode: 0o600 });
      await rename(tmp, this.file);
      return this.get();
    });
    return this.queue;
  }
}
