# Performance measurements

Reproduce with `node scripts/measure.mjs <label>` (starts the server on port 3299,
no sign-in, no prompts). Machine: the development Mac, Node 26.12.1. Each row is
the second of two consecutive runs.

| Metric | Baseline (47357c6) | After (feat/everyday-overhaul) |
| --- | --- | --- |
| Server cold start to listening | 186 ms | 199 ms |
| `/api/status` first call | 37 ms | 44 ms |
| `/api/status` median of 5 | 2 ms | 2 ms |
| Server RSS after start | 63 MB | 63 MB |
| `public/*.js` files on disk | 140 KB | 209 KB |
| `public/*.css` files on disk | 113 KB | 124 KB |

Cold start and the first `/api/status` call are within run-to-run noise
(±15 ms); the new settings, diagnostics and speech modules did not measurably
slow the server. More code ships on disk because of new features.

## What the browser downloads at startup

`node scripts/measure-page.mjs <checkoutDir> <label>` loads the page in headless
Chromium six times (first run discarded) and reports medians from the browser's
resource timing (decoded sizes, local server, signed out). Both checkouts were
measured twice back to back with identical results.

| Metric | Baseline (47357c6) | After |
| --- | --- | --- |
| Data loaded for the first screen | 713 KB | 651 KB |
| JavaScript loaded for the first screen | 406 KB | 331 KB |
| Requests | 21 | 24 |
| DOMContentLoaded | 74–76 ms | 76 ms |

The map library (Leaflet, ~163 KB JS + CSS) now loads only when a map is
shown, which more than pays for the new modules. Three more requests are the new
settings, setup and voice modules. Load time on a local server is unchanged; the
saving matters most on a slower 8 GB machine under memory pressure, which was
not available for measurement.

## Time to first spoken word

Measured by calling the server's `speak()` (macOS `say`, default voice) three
times each on a 1,284-character reply:

| | Whole reply at once (before) | First sentence chunk (after) |
| --- | --- | --- |
| Synthesis time before audio can start | 2.73–2.82 s | 1.44–1.46 s |

About 1.3 s of each `say` call is fixed start-up cost, so longer replies gain
more. The next chunk is synthesised while the current one plays.

Limits of these numbers: they are signed-out measurements. With a ChatGPT account
signed in, every `/api/status` call also fetches the model catalogue from OpenAI,
which could not be measured here. Model latency and Whisper latency depend on the
provider and model and were not benchmarked. Since this overhaul the model list
is cached for 60 seconds, so signed-in `/api/status` calls no longer fetch the
catalogue every time (not measured: needs a signed-in account).
