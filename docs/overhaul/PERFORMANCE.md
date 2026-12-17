# Performance measurements

Reproduce with `node scripts/measure.mjs <label>` (starts the server on port 3299,
no sign-in, no prompts). Machine: the development Mac, Node 26.12.1. Each row is
the second of two consecutive runs.

| Metric | Baseline (47357c6) | After |
| --- | --- | --- |
| Server cold start to listening | 186 ms | _pending_ |
| `/api/status` first call | 37 ms | _pending_ |
| `/api/status` median of 5 | 2 ms | _pending_ |
| Server RSS after start | 63 MB | _pending_ |
| `public/*.js` shipped | 140 KB | _pending_ |
| `public/*.css` shipped | 113 KB | _pending_ |

Limits of these numbers: they are signed-out measurements. With a ChatGPT account
signed in, every `/api/status` call also fetches the model catalogue from OpenAI,
which could not be measured here. Model latency and Whisper latency depend on the
provider and model and were not benchmarked.
