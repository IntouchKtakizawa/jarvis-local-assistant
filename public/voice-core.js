// Pure voice helpers shared by the browser app and the Node unit tests.

// Voice activity detection for hands-free (live) listening.
// It measures the room for a moment, then treats sound clearly above that
// noise floor as speech. Short clicks and bumps never count as speech, and a
// turn ends only after the configured pause.
export function createVAD({
  silenceMs = 1200,
  calibrationMs = 300,
  minSpeechMs = 250,
  noSpeechMs = 8000,
  minThreshold = 0.012,
  maxThreshold = 0.05,
} = {}) {
  let start = null;
  let floor = 0;
  let floorSamples = 0;
  let voicedMs = 0;
  let lastVoice = 0;
  let heard = false;
  const threshold = () => Math.min(maxThreshold, Math.max(minThreshold, floor * 3 + 0.004));
  return {
    get heard() {
      return heard;
    },
    get threshold() {
      return threshold();
    },
    // level: RMS of one audio frame (0..1); now and frameMs in milliseconds.
    // Returns "continue", "end" (a complete utterance) or "no-speech".
    push(level, now, frameMs) {
      if (start === null) start = now;
      if (now - start < calibrationMs) {
        floor = (floor * floorSamples + level) / (floorSamples + 1);
        floorSamples++;
        return "continue";
      }
      if (level > threshold()) {
        voicedMs += frameMs;
        lastVoice = now;
        if (voicedMs >= minSpeechMs) heard = true;
        return "continue";
      }
      if (!heard) {
        // Follow slow changes in background noise until the person speaks.
        floor = floor * 0.95 + level * 0.05;
        if (now - lastVoice > 600) voicedMs = 0; // isolated blips don't add up
        return now - start > noSpeechMs ? "no-speech" : "continue";
      }
      return now - lastVoice > silenceMs ? "end" : "continue";
    },
  };
}

// Splits a reply into speakable pieces so the first sentence can play while
// the rest is still being synthesised. Code blocks are dropped first so a
// fence is never cut in half.
export function speechChunks(text, { first = 160, max = 420 } = {}) {
  const clean = String(text)
    .replace(/```[\s\S]*?```/g, " (code omitted) ")
    .replace(/\s+/g, " ")
    .trim();
  if (!clean) return [];
  const sentences = clean.match(/[^.!?。！？]+(?:[.!?。！？]+["”’)\]]*|$)\s*/g) || [clean];
  const chunks = [];
  let current = "";
  for (const sentence of sentences) {
    const limit = chunks.length ? max : first;
    if (current && (current + sentence).length > limit) {
      chunks.push(current.trim());
      current = "";
    }
    if (sentence.length > max) {
      // A very long sentence: break at commas or spaces.
      let rest = sentence;
      while (rest.length > max) {
        let cut = rest.lastIndexOf(", ", max);
        if (cut < max / 2) cut = rest.lastIndexOf(" ", max);
        if (cut < 1) cut = max;
        chunks.push(rest.slice(0, cut + 1).trim());
        rest = rest.slice(cut + 1);
      }
      current = rest;
    } else current += sentence;
  }
  if (current.trim()) chunks.push(current.trim());
  return chunks.filter((c) => /[\p{L}\p{N}]/u.test(c));
}
