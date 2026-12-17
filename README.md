# JARVIS

A personal assistant that runs on your Mac: chat and talk to it, ask it to remember things, keep notes, and see answers as maps, weather, photos and small interactive panels. Your conversations, notes and memories are stored on your computer.

**Status:** experimental personal project, not a hosted service. [Security model](SECURITY.md) · [Overhaul audit](docs/overhaul/AUDIT.md) · [Performance](docs/overhaul/PERFORMANCE.md)

## Supported computers

| | |
| --- | --- |
| **Supported** | macOS on Apple Silicon (M1 or newer). Developed and tested on an M-series Mac. |
| **Should work, not tested** | macOS on Intel. |
| **Not supported** | Windows and Linux. The app may start, but the assistant's voice uses macOS speech and the launcher is a macOS `.command` file. |

**Requirements:** Node.js 22.9 or newer ([nodejs.org](https://nodejs.org) or `brew install node`), a modern browser (Safari, Chrome, Edge or Firefox), and one AI connection (below). 8 GB of memory is enough with a ChatGPT account or a small local model.

## Install and start

1. Download or clone this repository.
2. Double-click **Start-JARVIS.command**. (First time only: if macOS blocks it, right-click it → Open.)

The launcher checks your Node.js version, installs what it needs the first time (about 5 small packages), starts JARVIS and opens **http://127.0.0.1:3210/** in your browser. If JARVIS is already running it just opens the page. Keep the Terminal window open while you use JARVIS; close it to quit.

From a terminal you can instead run `npm run app` (the same launcher) or `npm start` (server only; no install step, no browser).

The first time, a short **setup** walks you through: your name, a system check, connecting an AI, the microphone and voice, and a test message. Every step can be skipped and changed later in **Settings**. To see it again: Settings → Advanced → Run setup again.

## Connecting an AI

Choose one in Settings → Basic → AI connection. Each choice keeps its **own** conversations and memory; "Copy conversations from…" copies them across without deleting anything.

| | ChatGPT account | Local model (Ollama) |
| --- | --- | --- |
| Where the thinking happens | OpenAI's servers | Your Mac |
| Cost | Included in your ChatGPT plan; that plan's usage limits apply | Free |
| Setup | Click **Continue with ChatGPT** and sign in | Install Ollama, download a model |
| Speed and quality | Best | Depends on the model and your Mac |

**ChatGPT account** uses OpenAI's "Sign in with ChatGPT" preview. No API key is needed and requests never switch to separately billed API usage. OpenAI may still refuse access because of account, region, policy or usage limits; JARVIS shows the reason and a way to fix it. Separately billed OpenAI **API keys are not supported** in this version. Sign-in tokens are stored on your Mac in `.local/auth/` (file permissions 600), never in the browser.

**Local model (Ollama):**

1. Install Ollama from [ollama.com/download](https://ollama.com/download) and open it.
2. In Terminal: `ollama pull qwen2.5:3b` (about 2 GB; recommended for 8 GB Macs). Larger models answer better but are slower; JARVIS warns when a model is over 5.5 GB, which may be slow or run out of memory on an 8 GB Mac.
3. JARVIS detects Ollama automatically. Pick the model in Settings → Model.

Use a model that supports tool calling (Qwen 2.5, Llama 3.1+, Mistral). Ollama's address, temperature and context length are in Settings → Advanced. Even with a local model, the internet features (web research, weather, maps, photos) contact public services; turn **Internet** off in the message box to stop that.

**Test connection** (Settings → Basic) sends a one-word request and reports the model and response time.

## Voice

Voice is optional.

- **The assistant's voice** uses the voices built into macOS. Choose a voice, speed and volume in Settings → Voice and press **Preview**.
- **Speech recognition** (talking to JARVIS) uses [whisper.cpp](https://github.com/ggml-org/whisper.cpp), which runs on your Mac:
  1. `brew install whisper-cpp`
  2. Settings → Microphone → **Download speech model** (one time, about 142 MB, stored in `models/`).

  JARVIS starts speech recognition when you first use the microphone and stops it after a few idle minutes to save memory (Settings → Advanced).

Click the microphone to dictate: what you said appears in the message box to check before sending. **Live voice** (Voice mode → Start live voice) is hands-free and turn-based: speak, pause, hear the answer, then it listens again. The pause length is adjustable (Settings → Microphone → "Pause before sending"). It adapts to background noise and ignores clicks; if it hears nothing twice in a row it pauses itself. Press the microphone while JARVIS is speaking to interrupt it; Escape or **End live voice** stops everything. The microphone is only on while the listening indicator shows.

"Local voice" means your **audio** never leaves the Mac. The **text** of what you said is sent to the AI like a typed message, so with a ChatGPT account it goes to OpenAI.

## Everyday use

- **Conversations** are saved automatically. Rename, search (⌘K) and delete them in Conversations. The 40 most recent are listed; older ones are archived on disk, never deleted, and still searchable.
- **Chat controls:** stop a reply (Escape), regenerate, edit and resend (↑ edits your last message), copy replies or code blocks. Failed requests keep your message with a **Retry** button. Drafts are kept per conversation.
- **Memory:** say "Remember that I prefer short answers." Search, edit and delete memories in Memory. Only memories relevant to a request are sent with it. Turn memory off in Workspace → Add-ons.
- **Notes:** "Save this as a note." Search, edit and delete in Workspace → Notes.
- **Personalisation:** your name, reply length, style and language in Settings → Personalisation.
- **Visual answers:** weather (Open-Meteo), maps (OpenStreetMap), photos (Wikimedia), a local planner and interactive panels (timers, checklists, calculators). Each can be turned off in Workspace → Add-ons.
- **Web research:** with Internet on, JARVIS can search and read public pages and links its sources. Pages are treated as untrusted data and cannot give JARVIS instructions.
- **Shortcuts:** ⌘⇧O new chat · ⌘K conversations · ⌘, settings · ⌘⇧C copy last reply · / focus the message box · Escape stop.

**Not available in this version:** reminders or notifications when JARVIS is closed (timers only alert while the page is open), email, calendar accounts (the planner is local to this browser), files on your computer, and controlling other apps.

## Privacy

| Stays on this Mac | Sent to the AI provider with each request |
| --- | --- |
| Conversations, notes, memories, preferences, settings, sign-in tokens, your voice recordings | Your message, the recent conversation, relevant memories and notes, and tool results used for the answer |

Everything is stored in `.local/` (or `JARVIS_DATA_DIR`). **Settings → Privacy → Export all my data** downloads everything as one JSON file. **Delete all my data** erases the current workspace after you type DELETE; sign-in is not removed (use Sign out for that).

The diagnostic log (Settings → Advanced → Export diagnostic log) contains system status and error codes only — no conversations, credentials, e-mail addresses or home folder paths.

## Troubleshooting

Start with **Settings → Advanced → Run diagnostics**: each line says what is wrong and how to fix it.

| Problem | Fix |
| --- | --- |
| "JARVIS couldn't reach its local service" | The Terminal window running JARVIS was closed or JARVIS stopped. Double-click Start-JARVIS.command, then press **Reconnect**. |
| "Node.js 22.9 or newer is required" | Install the current Node.js from nodejs.org, then start again. |
| ChatGPT: "sign-in expired" | Settings → AI connection → Continue with ChatGPT. Your conversations are kept. |
| ChatGPT: usage limit | Wait for your plan's limit to reset, or switch to a local model. |
| Ollama "isn't running" | Open the Ollama app. JARVIS reconnects by itself. |
| Ollama "has no models" / "model not found" | `ollama pull qwen2.5:3b`, then choose it in Settings → Model. |
| Replies are very slow with Ollama | Use a smaller model (3B). Close other large apps on 8 GB Macs. |
| Microphone "blocked" | System Settings → Privacy & Security → Microphone → allow your browser, then reload. |
| "Speech recognition isn't installed" | `brew install whisper-cpp`, then Settings → Microphone → Download speech model. |
| Live voice stops by itself | It heard nothing twice. Move closer or raise input volume; Settings → Microphone → Test microphone shows the level. |
| "Saved data was damaged and has been set aside" | JARVIS kept the damaged file as `<name>.corrupt-<time>.json` in `.local/workspace/` and started fresh. Nothing was deleted. |
| Port 3210 already in use | Set `PORT=3211` in `.env` and start again. |

## Configuration

Most options are in Settings. Optional `.env` values (copy `.env.example`): `PORT`, `AI_PROVIDER` (`chatgpt` or `ollama`, the first-run default), `OLLAMA_URL`, `OLLAMA_MODEL`, `MACOS_VOICE`, `WHISPER_URL` (use your own whisper-server), `WHISPER_BIN`, `JARVIS_DATA_DIR`, `JARVIS_NO_OPEN=1` (don't open the browser), `WEATHER_CITY`.

## Using the GitHub Pages website

The interface is also published at https://intouchktakizawa.github.io/jarvis-local-assistant/. It still talks to JARVIS running on your Mac: in the local app click **⌁** to generate a pairing code, then enter it in **Connect to Mac** on the website. Settings, diagnostics, export and sign-in are only available in the local app. Paired browsers expire after 90 days and can be revoked.

## Architecture

```
Browser (public/)                         Node.js server (server/), 127.0.0.1 only
  app.js          chat, voice loop  ──►     index.js       HTTP API, host/origin checks, CSP
  settings-ui.js  Settings              │   agent.js       tool loop (≤7 model turns, ≤12 tools)
  setup-ui.js     first-run setup       │   chatgpt.js     ChatGPT sign-in provider (streaming)
  workspace-ui.js conversations, memory │   ollama.js      Ollama provider (streaming)
  voice-core.js   turn detection,       │   context.js     history budget, relevant excerpts
                  speech chunking       │   tools.js       validated tools, permission checks
  chat-tools.js   code blocks, errors   │   workspace.js   JSON storage, archive, recovery
  message-ui.js   safe Markdown         │   settings.js    validated app settings
                                        │   speech.js      whisper-server lifecycle + model download
                                        │   voice.js       macOS speech synthesis
                                        └   diagnostics.js checks + sanitised log
```

Replies stream to the browser as newline-delimited JSON events (tokens, tool status, results). Data is written atomically to JSON files under `.local/`; older workspace files are read as-is and upgraded in memory, so existing conversations, memories and notes carry over unchanged.

## Development

```sh
npm test           # unit and integration tests (node:test)
npm run test:e2e   # headless browser journeys (Playwright, mock AI and speech servers) + website smoke test
node scripts/measure.mjs        # server start-up and API latency
node scripts/measure-page.mjs   # what the browser downloads at startup
```

The end-to-end suite starts JARVIS with a scripted Ollama stand-in, a fake microphone and a mock speech recogniser, and writes screenshots and `report.json` to `test/e2e/output/`. It does not test the real ChatGPT sign-in or real speech recognition.
