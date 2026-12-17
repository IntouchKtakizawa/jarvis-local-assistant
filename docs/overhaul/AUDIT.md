# Everyday overhaul — functionality audit (2026-12-17)

Branch: `feat/everyday-overhaul` (from `main` 47357c6). Nothing pushed. Pushing to
`main` triggers `.github/workflows/pages.yml`, which deploys the GitHub Pages site,
so this branch must not be merged or pushed without approval.

## Method

- Read the README, both earlier audits, `package.json`, `.env.example`, the launcher,
  and the server (`index.js`, `auth.js`, `chatgpt.js`, `voice.js`, `workspace.js`) and
  the client chat/voice paths in `public/app.js` and `public/message-ui.js`.
- Ran `npm test`: 80/80 pass on Node 26.12.1.
- Started the server locally and captured headless Chromium screenshots (desktop and
  390 px mobile). No console errors on load.
- Inspected the shape (keys and counts only) of the user's real install at
  `~/Documents/ChatGPT/Jarvis/.local/workspace`. `.local/auth` was not read.
  The real workspace is schema `version: 1` with keys
  `version, enabled, custom, memory, notes, chats` (no `projects` key: an older build).
  It contains 4 conversations. Its `models/` folder is empty.

## What works (verified)

| Area | Status | Evidence |
| --- | --- | --- |
| Server start, host/origin checks, CSP | Works | Started locally; `/api/status` 200 |
| ChatGPT sign-in (OAuth + PKCE, ID token verification, refresh, revoke) | Implemented; not live-tested | Unit tests; needs the owner's account |
| Streaming chat + tool loop | Implemented | Unit tests with stub providers |
| Stop generation | Works | `AbortController` wired to `#stop` |
| Markdown rendering (sanitised) | Works | `message-ui.js` uses marked + DOMPurify |
| Memory, notes, projects, activity log | Work | Unit tests |
| Web research with page-vs-snippet labelling, SSRF protection | Works | Unit tests |
| Local TTS (`say`) | Works on macOS | `/api/status` reports `tts: true` |

## Defects found (ranked)

### P0 — blocks ordinary users or loses data

1. **Fresh install cannot start from the launcher.** `Start-JARVIS.command` runs
   `npm start` without installing dependencies, so a fresh download crashes on the
   missing `jose` import. It also never opens the app in a browser.
2. **Saved conversations are silently deleted.** `saveChat` keeps only the newest 30
   (`s.chats.slice(0, 30)`); the 31st save permanently drops the oldest chat with no
   warning.
3. **Voice input never works out of the box.** No Whisper model is bundled and the
   real install's `models/` is empty. The only remedy is a terminal command in the
   README. The UI says "Start whisper-server".
4. ~~Long voice recordings fail.~~ **Withdrawn after re-reading the code:** the client
   already resamples to 16 kHz mono (`wav()`), so 45 s ≈ 1.44 MB, under the 2.2 MB
   limit. Kept here so the correction is visible.
5. **A corrupted workspace file blocks the whole app.** `Workspace.load` throws on
   invalid JSON, so every request fails with no recovery path.

### P1 — reliability and core experience

6. **Retry duplicates the conversation turn.** On failure, the user message and the
   failure text both stay in `history`, and the prompt is put back in the composer.
   Sending again adds a second copy of the same user turn and a fake assistant turn.
7. **Three coupled conversation caps.** The client stops at 78 messages
   ("Conversation is full"), `/api/chat` rejects more than 80 messages, and
   `saveChat` rejects more than 78/80. The server already budgets model context to
   48,000 characters, so the hard wall is unnecessary. An appended
   `[Tool outcomes: …]` suffix can also push a stored message past the 32,000-char
   request limit, which then makes every later send fail with "Invalid conversation".
8. **Provider is fixed by an environment variable.** Switching between ChatGPT and
   a local Ollama model requires editing `.env` and restarting from a terminal. The
   app never detects whether Ollama is installed or running.
9. **No connection test or actionable errors.** Errors surface as raw strings
   ("Microphone: Permission denied", "Whisper 500: …"). There is no recovery button.
10. **Missing everyday chat controls:** copy reply, regenerate, edit and resend,
    code-block copy, conversation rename and search, draft preservation, and
    keyboard shortcuts beyond Enter/Escape.
11. **Hardcoded identity.** "KENTA", "Kenta's workspace" and "What's on your mind,
    Kenta?" are fixed strings. No preferred-name, style, length or language setting.

### P2 — voice quality, transparency, performance

12. **Voice:** fixed silence threshold (0.018) and 1.5 s pause; no microphone
    selection; no "no speech heard" timeout (records the full 45 s); whole replies
    are synthesised before playback begins (slow first audio); markdown, code and
    URLs are read aloud; no speed/volume control; no way to interrupt and speak
    again in one step.
13. **No diagnostics centre** or sanitised log export.
14. **Memory:** no edit, no export; no "export all my data" or "delete all my data".
15. **Performance:** Leaflet (148 KB JS + 15 KB CSS) loads on every page view although
    maps are optional. `/api/status` re-fetches the model catalogue on every call
    when signed in.
16. **Tokens stored as a 0600 JSON file**, not in the macOS Keychain. Acceptable for a
    local single-user app; documented rather than changed (see report).

### Found during implementation

17. **Replies were not streamed.** Both providers received the full answer before
    anything appeared, although the UI showed a typing indicator. Long answers
    looked frozen and Stop could not show partial text.
18. **Doubled comma in the greeting** once a name is set (CSS already inserts ", ").
19. **Settings content below the fold could not be scrolled into view** after the
    settings dialog gained tabs.
20. **Disposing a map during its first layout threw** (`_leaflet_pos`).
21. **The launcher ignored `PORT` in `.env`** and opened the wrong address.
22. **The live GitHub Pages site does not start (pre-existing on `main`).** Commit
    47357c6 reformatted imports to double quotes, and `scripts/build-pages.js` only
    rewrote single-quoted `/vendor/` imports. The published `message-ui.js` imports
    `/vendor/marked.js`, which is a 404 under the `/jarvis-local-assistant/` subpath,
    so the interface script never runs on the website. Verified by fetching the live
    file and by serving the 47357c6 build under the subpath in headless Chromium.

## Resolution status

| # | Status | Commit |
| --- | --- | --- |
| 1 Launcher | Fixed: one-step launcher installs dependencies and opens the app | be35a03 |
| 2 Chats deleted | Fixed: overflow is archived, never deleted; archive is searchable | be35a03 |
| 3 Voice out of the box | Improved: managed speech service, in-app model download, setup step; still needs `brew install whisper-cpp` | 807267e |
| 5 Corrupt workspace | Fixed: damaged file set aside, fresh start, visible notice | be35a03 |
| 6 Retry duplicates | Fixed | 2b51035 |
| 7 Coupled caps | Fixed: one server-side context budget; 1,000 messages per chat | 2b51035 |
| 8 Provider by env var | Fixed: switch in Settings without restart | 807267e |
| 9 Errors | Fixed: human explanation, recovery action, technical details | 2b51035, 807267e |
| 10 Chat controls | Fixed | 2b51035 |
| 11 Hardcoded identity | Fixed in UI and prompt; ChatGPT sign-in `agent_name_hint` left unchanged | 2b51035 |
| 12 Voice | Fixed: adaptive VAD, configurable pause, mic selection, error state, interruption, chunked speech | 807267e, 02c6d2e |
| 13 Diagnostics | Fixed | 807267e |
| 14 Memory and data | Fixed: edit/search memory and notes, export all, delete all with typed confirmation | 2b51035, 807267e |
| 15 Leaflet | Fixed: loaded on first map | 5d50308 |
| 16 Token storage | Unchanged (documented limitation) | — |
| 17 Streaming | Fixed for both providers | 2b51035 |
| 18–21 | Fixed | 02c6d2e, 807267e, 5d50308, this release |
| 22 Pages build | Fixed: quote-agnostic rewrite, build fails on root-relative imports, website smoke test | this release (not deployed) |

## Hazard noted before implementation

Workspace data is keyed by a hash of the account id: the ChatGPT account id, or the
fixed id `ollama-local`. Runtime provider switching must not hide the user's data.
Policy chosen: each provider keeps its own workspace (as today), the UI states which
workspace is active, and users can copy conversations, memory and notes between
workspaces explicitly. Storage is never re-keyed silently.

## Not verifiable in this environment

- ChatGPT plan inference: needs the owner's sign-in. Covered by unit tests and a
  test-only stub provider that cannot load in a normal run.
- Whisper transcription: `whisper-server` is installed but no model is present.
  Downloading one is left to the user (one click in setup).
- Real microphone and speakers: headless Chromium uses a fake media device.
