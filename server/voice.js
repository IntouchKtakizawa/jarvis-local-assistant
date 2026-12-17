import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, access } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
export const ttsProvider =
  process.env.TTS_PROVIDER ||
  (process.platform === "darwin" ? "macos" : "none");
function run(command, args, input, signal) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { signal, timeout: 45000 });
    let error = "";
    child.stderr.on("data", (c) => (error += c.toString().slice(0, 1000)));
    child.on("error", reject);
    child.on("close", (code) =>
      code === 0
        ? resolve()
        : reject(new Error(error || `${command} exited ${code}`)),
    );
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}
export async function voiceStatus() {
  if (ttsProvider === "macos" && process.platform === "darwin") return true;
  if (ttsProvider === "piper" && process.env.PIPER_MODEL) {
    try {
      await access(process.env.PIPER_MODEL);
      return true;
    } catch {
      return false;
    }
  }
  return false;
}
let voiceCache = null;
// Installed macOS voices: [{ name, locale }]. Cached for the process lifetime.
export async function listVoices() {
  if (ttsProvider !== "macos" || process.platform !== "darwin") return [];
  if (voiceCache) return voiceCache;
  const output = await new Promise((resolve) => {
    const child = spawn("/usr/bin/say", ["-v", "?"], { timeout: 10000 });
    let text = "";
    child.stdout.on("data", (d) => (text += d));
    child.on("error", () => resolve(""));
    child.on("close", () => resolve(text));
  });
  voiceCache = output
    .split("\n")
    .map((line) => line.match(/^(.+?)\s+([a-z]{2,3}_[A-Z0-9]{2,3})\s+#/))
    .filter(Boolean)
    .map(([, name, locale]) => ({ name: name.trim(), locale: locale.replace("_", "-") }))
    .filter((v, i, all) => all.findIndex((x) => x.name === v.name) === i);
  return voiceCache;
}
// Remove markdown, code and links so replies sound natural when read aloud.
export function speakable(text) {
  return String(text)
    .replace(/```[\s\S]*?```/g, " (code omitted) ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/g, "link")
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/^\s*[-*+]\s+/gm, "")
    .replace(/\|/g, " ")
    .replace(/[*_~>#]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
}
export async function speak(text, signal, { voice, rate } = {}) {
  const dir = await mkdtemp(join(tmpdir(), "kenta-voice-"));
  const file = join(dir, "speech.wav");
  try {
    if (ttsProvider === "macos" && process.platform === "darwin")
      await run(
        "/usr/bin/say",
        [
          "-v",
          voice || process.env.MACOS_VOICE || "Daniel",
          "-r",
          String(Math.round(rate || 175)),
          "--file-format=WAVE",
          "--data-format=LEI16@22050",
          "-o",
          file,
          "-f",
          "-",
        ],
        text,
        signal,
      );
    else if (ttsProvider === "piper" && process.env.PIPER_MODEL)
      await run(
        process.env.PIPER_BIN || "piper",
        ["--model", process.env.PIPER_MODEL, "--output_file", file],
        text,
        signal,
      );
    else throw new Error("Local TTS is not configured. See README.");
    return await readFile(file);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
export async function transcribe(wav, url, signal) {
  const form = new FormData();
  form.append("file", new Blob([wav], { type: "audio/wav" }), "recording.wav");
  form.append("response_format", "json");
  const response = await fetch(`${url}/inference`, {
    method: "POST",
    body: form,
    signal,
  });
  if (!response.ok)
    throw new Error(
      `Whisper ${response.status}: ${(await response.text()).slice(0, 200)}`,
    );
  const data = await response.json();
  return data.text?.trim() || "";
}
