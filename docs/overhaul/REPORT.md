# JARVIS everyday overhaul — final report

Branch `feat/everyday-overhaul` (from `main` 47357c6), version 0.5.0. **Not pushed, not merged, not deployed.** This report is for approval.

## 1. Audit summary

Full audit: [AUDIT.md](AUDIT.md). The baseline worked for its author but not for an ordinary user:

- **Data loss:** conversations beyond the newest 30 were silently deleted on save.
- **Could not start:** the launcher did not install dependencies; a damaged workspace file blocked the whole app.
- **Voice never worked out of the box:** no speech model, no guidance.
- **Chat felt broken:** replies were not streamed (the whole answer arrived at the end), retry duplicated the turn, and three different length caps conflicted.
- **Stuck on one provider:** switching between ChatGPT and Ollama needed an environment variable and a restart.
- **Errors were raw strings** with no recovery action. There was no diagnostics view.
- **Hardcoded owner identity** ("Kenta").
- **Found during this work:** the **live GitHub Pages site does not start**. The last formatting commit on `main` broke `scripts/build-pages.js`, so the published `message-ui.js` imports `/vendor/marked.js`, which returns 404 under the project subpath. This was verified by fetching the live file.

## 2. What changed

| Area | Changes |
| --- | --- |
| **Start-up** | One-step launcher. It checks the Node version, installs dependencies on first run, reuses a running instance, opens the browser and honours `PORT` from `.env`. Damaged data files are set aside, never deleted, with a visible notice. |
| **Onboarding** | First-run setup: welcome and name, system check, connect AI, microphone and voice, test message, done. Every step can be skipped. Completion is remembered, and setup can be re-run from Settings. |
| **AI connections** | ChatGPT ↔ Ollama switch in Settings without a restart. Models show human-readable names with a recommended default. The chosen model is remembered per provider. Added a connection test, Reconnect, and a 60 s model cache. Each provider keeps its own workspace, with an explicit "copy conversations from…". The ChatGPT sign-in flow is unchanged. API keys are clearly marked as unsupported. |
| **Chat** | Real token streaming (both providers), Stop, Regenerate, Edit and resend, Copy, highlighted code blocks with Copy, per-conversation drafts, smart autoscroll with a "jump to latest" button, and keyboard shortcuts. A failed request keeps the message and shows Retry without duplicates. Conversations get automatic titles and can be renamed and searched, including archived ones. Up to 1,000 messages per chat, with one server-side context budget. |
| **Errors** | Every failure shows a plain explanation, a recovery button (Retry / Reconnect / Sign in / Open settings / New chat) and optional technical details. |
| **Voice** | State machine: Ready, Listening, Transcribing, Thinking, Speaking and Error. Microphone selection. Adaptive turn detection: it calibrates to room noise, ignores clicks, uses a configurable pause and times out on silence. Live voice pauses after two silent turns. Pressing the mic interrupts speech. The mic is released whenever listening ends. Speech is synthesised sentence by sentence. Voice, speed and volume have a preview. Speech recognition starts on demand, stops when idle and has an in-app model download with integrity checks. |
| **Memory and data** | Memory and notes can be searched, edited and deleted (with confirmation). Duplicates are refused. Export all data as JSON. Delete all data requires typing DELETE. Personalisation covers name, reply length, style and language. |
| **Settings** | Split into Basic and Advanced. Advanced holds the diagnostics centre (Run diagnostics, Test AI, Test mic, Test voice, Reconnect, Export sanitised log), context explanation, performance options, model parameters and activity. |
| **Performance** | The map library loads on first use, not at startup. |
| **Website** | The Pages build works again. A guard makes the build fail if a root-relative import slips through. The website hides settings that need the Mac app and explains why. |
| **Docs** | README rewritten: supported Macs, install, providers, voice, privacy, troubleshooting, limitations, architecture. Added the audit, performance and this report. |

**Not added, by design.** Reminders, email, calendar accounts, file access and app control are not implemented. The README states this. Timers alert only while the page is open.

## 3. Architecture

The same layering is kept: browser modules in `public/`, and a Node server on 127.0.0.1 in `server/`. New modules:

- `server/settings.js`: validated app settings, atomic writes.
- `server/models.js`: model names and recommendation.
- `server/speech.js`: whisper-server lifecycle and model download.
- `server/diagnostics.js`: checks and log redaction.
- `public/settings-ui.js`, `public/setup-ui.js`: Settings and first-run setup.
- `public/chat-tools.js`: code blocks, clipboard, error explanations.
- `public/voice-core.js`: pure VAD and speech chunking, shared with the unit tests.

Diagram: [README → Architecture](../../README.md#architecture).

## 4. Data and migration

- **No storage format change.** New fields (`preferences`, `notices`, the archive file, `settings.json`) are optional. Older workspace files load as they are. Nothing is rewritten until the user saves.
- **Overflow is archived, not deleted.** `.local/workspace/archive/<account>.json` holds chats beyond the 40 most recent, and they stay searchable. A damaged file is renamed `<name>.corrupt-<time>.json`.
- **Tested against the owner's real data at final code (0b1af72 + tests).** A copy of the real workspace file from `~/Documents/ChatGPT/Jarvis/.local/workspace/` was used:
  - 4 chats were listed.
  - The 14-message chat opened intact.
  - Search found it.
  - A new chat saved.
  - The export contained all 4 originals plus the new one.
  - The original file's SHA-256 was identical before and after.
  - `.local/auth` was not read.
- Settings and preferences are stored separately from the conversations, so an older JARVIS ignores them.

### Upgrading the existing install (`~/Documents/ChatGPT/Jarvis`, not a git checkout)

1. Quit JARVIS (close its Terminal window).
2. Back up `~/Documents/ChatGPT/Jarvis/.local` (for example, duplicate the folder in Finder).
3. Copy the new code over the old folder, keeping data and extra folders:
   ```bash
   rsync -a --exclude .local --exclude .env --exclude models --exclude node_modules --exclude .git "/Users/epikkenta/Claude code/jarvis-local-assistant/" ~/Documents/ChatGPT/Jarvis/
   ```
4. Double-click `Start-JARVIS.command`. It updates the dependencies and opens the app.

What the owner will see on first launch:

- **The setup wizard opens once,** because existing installs have no "setup complete" flag. This is intended: it collects the name that is no longer hardcoded.
- **The greeting says "What's on your mind?"** without "Kenta" until a name is entered, either in setup or in Settings → Personalisation.
- **Conversations, memories and notes are unchanged.**

## 5. Performance (measured, not estimated)

Details and method: [PERFORMANCE.md](PERFORMANCE.md).

| | Before | After |
| --- | --- | --- |
| Data loaded for first screen | 713 KB | 651 KB |
| JavaScript loaded for first screen | 406 KB | 331 KB |
| DOMContentLoaded (local) | 74–76 ms | 76 ms |
| Server cold start / RSS | 186 ms / 63 MB | 199 ms / 63 MB (within noise) |
| Synthesis before first spoken word (1,284-char reply) | 2.73–2.82 s | 1.44–1.46 s |
| Real `qwen2.5:3b` connection test | — | 2.7 s |

Not measured: behaviour on an 8 GB Mac (none available), and ChatGPT latency (needs the owner's account).

## 6. Security

- **No new network listeners.** Settings, speech, diagnostics, export and workspace-copy endpoints are refused for paired remote browsers (local app only).
- **Settings are validated on the server:** Ollama URL must be local, voice name is pattern-checked, numeric ranges are clamped.
- **Speech model downloads** accept catalogue names only. The file's magic bytes and size are verified before install. A cancelled or failed download is removed.
- **Diagnostic logs redact** e-mail addresses, tokens, Bearer headers, UUIDs and home paths. They contain no conversation content (tested).
- **Destructive actions need confirmation:** delete chat, memory, note and project use two-step confirm; delete-all needs DELETE typed.
- **Nothing changed in sign-in.** No tokens in frontend code (grep-checked). The shell and filesystem stay closed to the model.
- **Unchanged limitation:** sign-in tokens are stored in a 0600 JSON file, not the macOS Keychain.

## 7. Test results

**Automated (all passing at the final commit):**

- `npm test`: **106 passed, 0 failed.** These are the 80 original tests plus new ones for storage, migration and recovery, streaming, VAD and speech chunking, and speech-model download.
- `npm run test:e2e`: **21 journeys passed, 0 failed**, in headless Chromium with a scripted Ollama, a mock whisper-server and a fake microphone file. Covered: first-run setup, streaming, copy, regenerate, edit, code blocks, failure and retry, interrupted stream, stop, reload persistence, search and rename, outage and reconnect, live voice loop, voice interruption, dictation, lazy map, settings and preferences, diagnostics and sanitised log, an accessibility check for unnamed controls, 390 px overflow, export and delete-all.
  - 15 console errors were logged, all caused deliberately by the tests: 2 from the outage journey, 12 aborted map-tile requests, and 1 rejected delete without DELETE.
- **Website smoke test: 7 passed.** The Pages build was served under the project subpath on a non-local host name.

**Real runs (manual, not mocked):**

- Real Ollama `qwen2.5:3b` through the JARVIS API:
  - The connection test passed in 2.7 s.
  - Tokens streamed.
  - The calculator tool returned 17×23 = 391.
  - The memory tool saved a fact, which the workspace stored.
- Headless screenshot review of setup (desktop and phone), Settings Basic and Advanced, and diagnostics.
- Launcher on a fresh copy, including a custom `PORT`.
- The real speech-model URLs answer 200, with sizes matching the integrity thresholds. This was a HEAD request only; no download.

**Not verified:**

- The real ChatGPT sign-in, streaming and tool calls (only mocked SSE).
- Real whisper transcription and the full 142 MB model download.
- A real microphone and speakers.
- An 8 GB Mac.
- The GitHub Pages site when paired with a real Mac.

## 8. Usability scores (my judgement, not measurements)

| Category | Before | After | Evidence |
| --- | --- | --- | --- |
| Functionality | 55 | 80 | Streaming, chat controls, provider switching, voice loop, data export are all covered by E2E tests. |
| Reliability | 40 | 80 | No silent chat deletion, damaged-data recovery, retry without duplicates; tested against real data. |
| Usability | 45 | 78 | Setup wizard, actionable errors, Basic/Advanced settings, troubleshooting table. |
| Performance | 65 | 72 | First-screen JavaScript −18 %, first spoken word about 1.3 s sooner; 8 GB machine not measured. |
| Security | 70 | 76 | Local-only admin endpoints, redacted logs, typed confirmation; token storage unchanged. |
| Maintainability | 60 | 74 | Server and UI split into focused modules; 26 new unit tests, E2E and website suites. `app.js` is still large (~1,800 lines). |

## 9. Remaining limitations

- **Voice is not hands-free on its own.** Speech recognition needs `brew install whisper-cpp` once.
- **Live voice is turn-based.** You can interrupt by pressing the mic, but not by talking over JARVIS (this avoids feedback loops without echo cancellation).
- **Each provider has its own workspace.** Copying between them is manual.
- **No reminders, email, calendar accounts, file access or app control.**
- **Sign-in tokens are not in the Keychain.**
- **The model list cache was not measured** with a signed-in account.

## 10. Commits

```
2686f9b docs: add overhaul functionality audit and performance baseline
be35a03 fix: never delete saved chats; recover damaged workspace; one-step launcher
2b51035 feat(chat): real streaming, retry without duplicates, everyday chat controls
807267e feat: provider switching, first-run setup, diagnostics and two-level settings
02c6d2e feat(voice): adaptive turn detection, error state, faster speech, tested voice loop
5d50308 perf: load the map library on first use; fix map teardown error
0b1af72 fix(pages): website build works again; docs, measurements and 0.5.0
(final)  test: speech-model download, real-data check, phone-width check; final report
```

**Files:** 40 files, about 5,900 lines added and 580 removed. New:

- `server/settings.js`, `models.js`, `speech.js`, `diagnostics.js`
- `public/settings-ui.js`, `setup-ui.js`, `chat-tools.js`, `voice-core.js`
- `scripts/launch.js`, `measure.mjs`, `measure-page.mjs`
- `test/storage`, `streaming`, `voice-core` and `speech-download` tests
- `test/e2e/*`
- `docs/overhaul/*`

## 11. Deployment

- **Pushing `main` deploys the website** (`.github/workflows/pages.yml`). The live site is broken on `main` today, and this branch fixes it.
- **Pushing only the branch does not deploy.**
- **The local app is unaffected by Pages.** To update it, follow §4.

Options:

1. **Push the branch and open a pull request** for review. Nothing deploys.
2. **Merge into `main` and push.** This deploys the fixed website. Then run `npm run test:e2e` once more on `main`.
