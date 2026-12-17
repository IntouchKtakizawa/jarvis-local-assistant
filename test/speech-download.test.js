import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SpeechService } from "../server/speech.js";

const NAME = "ggml-test.en.bin";
const catalogue = { [NAME]: { label: "Test", mb: 0.01 } }; // ~10 KB expected
const settingsStub = () => {
  const values = {};
  return { values, get: () => ({ speechIdleMinutes: 0, ...values }), update: async (p) => Object.assign(values, p) };
};
const modelBytes = (magic = "lmgg", size = 12_000) => {
  const b = Buffer.alloc(size, 7);
  b.write(magic, 0, "latin1");
  return b;
};
const until = async (fn, ms = 3000) => {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 10));
  }
};
async function service(fetcher) {
  const dir = await mkdtemp(join(tmpdir(), "jarvis-speech-"));
  const settings = settingsStub();
  const s = new SpeechService({
    url: "http://127.0.0.1:9",
    modelsDir: dir,
    settings,
    env: { WHISPER_BIN: "/nonexistent", PATH: "" },
    fetcher,
    catalogue,
    source: "http://mirror.test/",
  });
  return { s, dir, settings };
}

test("a downloaded speech model is verified, installed and selected", async () => {
  let asked;
  const { s, dir, settings } = await service(async (url) => {
    asked = url;
    return new Response(modelBytes(), { headers: { "content-length": "12000" } });
  });
  try {
    s.startDownload(NAME);
    await until(() => s.download.state !== "downloading");
    assert.equal(s.download.state, "done", s.download.error);
    assert.equal(asked, "http://mirror.test/" + NAME);
    assert.deepEqual(await readdir(dir), [NAME]); // .partial renamed, nothing left over
    assert.equal(settings.values.speechModel, NAME);
    const status = await s.status();
    assert.ok(status.models.some((m) => m.name === NAME));
    assert.equal(status.selected, NAME);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a file that isn't a speech model is rejected and removed", async () => {
  const { s, dir } = await service(async () => new Response(modelBytes("<htm")));
  try {
    s.startDownload(NAME);
    await until(() => s.download.state !== "downloading");
    assert.equal(s.download.state, "failed");
    assert.match(s.download.error, /isn’t a valid speech model/);
    assert.deepEqual(await readdir(dir), []);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a truncated download is rejected", async () => {
  const { s, dir } = await service(async () => new Response(modelBytes("lmgg", 2000)));
  try {
    s.startDownload(NAME);
    await until(() => s.download.state !== "downloading");
    assert.equal(s.download.state, "failed");
    assert.deepEqual(await readdir(dir), []);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("cancelling stops the download and removes the partial file", async () => {
  const { s, dir } = await service(async (url, { signal }) => {
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(modelBytes().subarray(0, 4000)));
        signal.addEventListener("abort", () => controller.error(new DOMException("aborted", "AbortError")));
      },
    });
    return new Response(stream);
  });
  try {
    s.startDownload(NAME);
    await until(() => s.download.received > 0);
    assert.throws(() => s.startDownload(NAME), /already running/);
    s.cancelDownload();
    await until(() => s.download.state !== "downloading");
    assert.equal(s.download.state, "cancelled");
    assert.deepEqual(await readdir(dir), []);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("unknown model names are refused", async () => {
  const { s, dir } = await service(async () => new Response(""));
  try {
    assert.throws(() => s.startDownload("../../etc/passwd"), /Unknown speech model/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
