import test from "node:test";
import assert from "node:assert/strict";
import { createVAD, speechChunks } from "../public/voice-core.js";

// Feeds a sequence of [level, durationMs] segments in 85 ms frames (4096 samples at 48 kHz).
function run(vad, segments, frameMs = 85) {
  let now = 0;
  for (const [level, ms] of segments) {
    for (let t = 0; t < ms; t += frameMs) {
      now += frameMs;
      const result = vad.push(level, now, frameMs);
      if (result !== "continue") return { result, at: now };
    }
  }
  return { result: "continue", at: now };
}

test("VAD ends a turn only after the configured pause", () => {
  const short = run(createVAD({ silenceMs: 800 }), [[0.003, 400], [0.08, 1200], [0.003, 3000]]);
  const long = run(createVAD({ silenceMs: 2000 }), [[0.003, 400], [0.08, 1200], [0.003, 3000]]);
  assert.equal(short.result, "end");
  assert.equal(long.result, "end");
  assert.ok(long.at - short.at >= 1000, `pause setting ignored: ${short.at} vs ${long.at}`);
});

test("VAD does not end a turn during a natural mid-sentence pause", () => {
  const vad = createVAD({ silenceMs: 1200 });
  const r = run(vad, [[0.003, 400], [0.08, 800], [0.003, 700], [0.08, 800]]);
  assert.equal(r.result, "continue");
  assert.ok(vad.heard);
});

test("VAD ignores short clicks and reports no speech", () => {
  const vad = createVAD({ noSpeechMs: 3000 });
  const r = run(vad, [[0.003, 400], [0.2, 85], [0.003, 1000], [0.2, 85], [0.003, 3000]]);
  assert.equal(r.result, "no-speech");
  assert.equal(vad.heard, false);
});

test("VAD adapts to a noisy room instead of treating noise as speech", () => {
  const vad = createVAD({ noSpeechMs: 3000 });
  const r = run(vad, [[0.025, 5000]]); // steady fan noise above the old fixed 0.018 threshold
  assert.equal(r.result, "no-speech");
  const speaking = createVAD();
  assert.equal(run(speaking, [[0.025, 400], [0.12, 800], [0.025, 2000]]).result, "end");
});

test("speech chunks start short, never split code, and keep all words", () => {
  const text =
    "Sure. Here is the plan for today, with three steps. " +
    "First, we review the notes and pick the important parts. Second, we write it up. Third, we check it again carefully.\n```js\nconsole.log('a. b. c.')\n```\nDone!";
  const chunks = speechChunks(text);
  assert.ok(chunks[0].length <= 160, "first chunk too long");
  assert.ok(chunks.length >= 2);
  assert.ok(!chunks.join(" ").includes("console.log"));
  assert.ok(chunks.join(" ").includes("(code omitted)"));
  for (const w of ["Sure.", "plan", "Second,", "carefully.", "Done!"]) assert.ok(chunks.join(" ").includes(w), w);
});

test("speech chunks break a very long sentence", () => {
  const long = Array.from({ length: 200 }, (_, i) => "word" + i).join(" ");
  const chunks = speechChunks(long, { max: 300 });
  assert.ok(chunks.length > 3);
  assert.ok(chunks.every((c) => c.length <= 301));
  assert.equal(chunks.join(" ").split(" ").length, 200);
});

test("speech chunks drop empty or symbol-only text", () => {
  assert.deepEqual(speechChunks(""), []);
  assert.deepEqual(speechChunks("```\nonly code\n```").length, 1); // "(code omitted)"
  assert.deepEqual(speechChunks("..."), []);
});
