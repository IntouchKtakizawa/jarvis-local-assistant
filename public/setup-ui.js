// Guided first-run setup: welcome → system check → AI connection → voice &
// microphone → test → done. Every step after the first can be skipped, and
// finishing (or skipping) is remembered in settings.json.
import { postJSON, micError, micConstraints } from "./settings-ui.js";

const el = (tag, props = {}, ...children) => {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...children.filter((c) => c !== null && c !== undefined));
  return e;
};
const STEPS = ["Welcome", "System check", "Connect AI", "Voice", "Test", "Done"];

export function initSetup({ api, refresh, getStatus, settingsUI, workspaceUI, speak, onPreferences }) {
  const dialog = el("dialog", { id: "setup", className: "setup-dialog" });
  dialog.setAttribute("aria-labelledby", "setup-title");
  document.body.append(dialog);
  let step = 0;
  let poll = null;
  dialog.addEventListener("cancel", (e) => e.preventDefault());
  dialog.addEventListener("close", () => clearInterval(poll));

  function frame(title, intro, body, { next = "Continue", onNext, skip = true, back = step > 0 } = {}) {
    clearInterval(poll);
    const progress = el(
      "ol",
      { className: "setup-progress", ariaLabel: "Setup progress" },
      ...STEPS.map((name, i) =>
        el("li", { className: i < step ? "done" : i === step ? "current" : "", textContent: name, ariaCurrent: i === step ? "step" : null }),
      ),
    );
    const actions = el("div", { className: "setup-actions" });
    if (back) actions.append(el("button", { type: "button", className: "text-button", textContent: "Back", onclick: () => go(step - 1) }));
    actions.append(el("span", { className: "compose-spacer" }));
    if (skip && step < STEPS.length - 1)
      actions.append(el("button", { type: "button", className: "text-button", textContent: step === 0 ? "Skip setup" : "Skip this step", onclick: () => (step === 0 ? finish() : go(step + 1)) }));
    const nextButton = el("button", { type: "button", className: "signin", textContent: next });
    nextButton.onclick = async () => {
      nextButton.disabled = true;
      try {
        if (onNext && (await onNext()) === false) return;
        if (step === STEPS.length - 1) finish();
        else go(step + 1);
      } finally {
        nextButton.disabled = false;
      }
    };
    actions.append(nextButton);
    dialog.replaceChildren(
      progress,
      el("div", { className: "eyebrow", textContent: `STEP ${step + 1} OF ${STEPS.length}` }),
      el("h2", { id: "setup-title", textContent: title }),
      el("p", { className: "setup-intro", textContent: intro }),
      body,
      actions,
    );
    (dialog.querySelector(".setup-body input, .setup-body button") || nextButton).focus();
  }

  function go(n) {
    step = Math.max(0, Math.min(STEPS.length - 1, n));
    [welcome, systemCheck, connect, voice, test, done][step]();
  }

  function welcome() {
    const name = el("input", { id: "setup-name", maxLength: 40, placeholder: "Your first name (optional)", autocomplete: "given-name", value: workspaceUI.state.preferences?.name || "" });
    frame(
      "Welcome to JARVIS",
      "A personal assistant that lives on your computer. This takes about two minutes, and you can change everything later in Settings.",
      el("div", { className: "setup-body" }, el("label", {}, "What should JARVIS call you?", name)),
      {
        next: "Get started",
        onNext: async () => {
          const prefs = { ...(workspaceUI.state.preferences || {}), name: name.value };
          await workspaceUI.action({ action: "savePreferences", preferences: prefs }).catch(() => {});
          await workspaceUI.refresh().catch(() => {});
          onPreferences();
        },
      },
    );
  }

  async function systemCheck() {
    const list = el("ul", { className: "diagnostics" }, el("li", { textContent: "Checking this computer…" }));
    frame("Checking your computer", "JARVIS looks for what it needs. Nothing here is required except the JARVIS service itself.", el("div", { className: "setup-body" }, list));
    try {
      const r = await api("/api/diagnostics");
      const report = await r.json();
      const wanted = ["backend", "internet", "storage", "auth", "stt", "tts"];
      list.replaceChildren(
        ...report.results
          .filter((c) => wanted.includes(c.id))
          .map((c) => {
            const li = el("li", {}, el("i", { ariaHidden: "true" }), el("b", { textContent: c.label }), el("span", { textContent: c.detail }));
            li.dataset.status = c.status === "error" && c.id === "auth" ? "warn" : c.status;
            if (c.fix) li.append(el("small", { textContent: c.fix }));
            return li;
          }),
      );
      list.append(el("li", { className: "fine", textContent: `${report.platform} · ${report.memoryGB} GB memory${report.memoryGB <= 8 ? " · JARVIS will use lightweight defaults." : ""}` }));
    } catch {
      list.replaceChildren(el("li", { textContent: "JARVIS couldn’t reach its local service. Make sure the JARVIS window is still open." }));
    }
  }

  async function connect() {
    const status = getStatus();
    const current = settingsUI.info?.settings.provider || status.provider;
    const state = el("p", { className: "setup-status", role: "status" });
    const extra = el("div");
    const option = (value, title, text) => {
      const input = el("input", { type: "radio", name: "setup-provider", value, checked: current === value });
      input.onchange = async () => {
        state.textContent = "Switching…";
        try {
          await settingsUI.saveSettings({ provider: value });
          await refresh({ quiet: true });
          await workspaceUI.refresh().catch(() => {});
        } catch (e) {
          state.textContent = e.message;
        }
        update();
      };
      return el("label", { className: "provider-option" }, input, el("span", {}, el("b", { textContent: title }), el("small", { textContent: text })));
    };
    const update = () => {
      const s = getStatus();
      const provider = s.provider;
      extra.replaceChildren();
      if (s.connected) {
        state.textContent = `✓ Connected — ${s.models.length} model${s.models.length === 1 ? "" : "s"} available.`;
        state.dataset.ok = "true";
        return;
      }
      state.dataset.ok = "false";
      if (provider === "chatgpt") {
        state.textContent = s.auth?.pending ? "Finish signing in in the window that opened, then come back here." : "Sign in with your ChatGPT account. No API key is needed; your plan’s usage limits apply.";
        extra.append(el("button", { type: "button", className: "signin", textContent: s.auth?.pending ? "Continue sign-in ↗" : "Continue with ChatGPT ↗", onclick: () => document.querySelector("#sign-in").click() }));
      } else {
        const o = settingsUI.info?.ollama;
        state.textContent = !o?.installed
          ? "Ollama isn’t installed. It’s free:"
          : !o.running
            ? "Ollama is installed but not running. Open the Ollama app."
            : "Ollama is running but has no models yet:";
        extra.append(
          el(
            "ol",
            { className: "setup-steps" },
            el("li", {}, "Download Ollama from ", el("a", { href: "https://ollama.com/download", target: "_blank", rel: "noopener noreferrer", textContent: "ollama.com/download ↗" }), " and open it."),
            el("li", {}, "In Terminal, run ", el("code", { textContent: "ollama pull qwen2.5:3b" }), " (about 2 GB; suits 8 GB Macs)."),
            el("li", {}, "JARVIS checks again automatically."),
          ),
        );
      }
    };
    frame(
      "Connect an AI",
      "Choose where JARVIS’s thinking happens. You only need one.",
      el(
        "div",
        { className: "setup-body" },
        el(
          "div",
          { className: "provider-choice", role: "radiogroup", ariaLabel: "AI provider" },
          option("chatgpt", "ChatGPT account", "Best answers. Uses your ChatGPT plan; prompts go to OpenAI."),
          option("ollama", "Local model (Ollama)", "Private and free. Runs on this computer; needs a one-time download."),
        ),
        el("p", { className: "fine", textContent: "Separately billed OpenAI API keys aren’t supported in this version." }),
        state,
        extra,
      ),
      { next: "Continue" },
    );
    await settingsUI.load().catch(() => {});
    update();
    // Keep checking so sign-in or a new Ollama model is picked up without clicks.
    poll = setInterval(async () => {
      await refresh({ quiet: true });
      if (settingsUI.info?.settings.provider === "ollama") await settingsUI.load().catch(() => {});
      update();
    }, 3000);
  }

  async function voice() {
    const mic = el("p", { role: "status", className: "setup-status" });
    const speechLine = el("p", { role: "status", className: "setup-status" });
    const speechActions = el("div", { className: "test-row" });
    const allow = el("button", {
      type: "button",
      className: "outline",
      textContent: "Allow microphone",
      onclick: async () => {
        try {
          const stream = await navigator.mediaDevices.getUserMedia({ audio: micConstraints() });
          stream.getTracks().forEach((t) => t.stop());
          mic.textContent = "✓ Microphone allowed. It’s only on while JARVIS is listening.";
          mic.dataset.ok = "true";
          settingsUI.listMicrophones().catch(() => {});
        } catch (e) {
          mic.textContent = micError(e);
          mic.dataset.ok = "false";
        }
      },
    });
    const preview = el("button", { type: "button", className: "outline", textContent: "Hear JARVIS’s voice ▷", onclick: () => document.querySelector("#test-voice").click() });
    const renderSpeech = async () => {
      await settingsUI.load().catch(() => {});
      const sp = settingsUI.info?.speech;
      speechActions.replaceChildren();
      if (!sp) return;
      if (sp.download?.state === "downloading") {
        const pct = sp.download.total ? Math.round((100 * sp.download.received) / sp.download.total) : 0;
        speechLine.textContent = `Downloading speech model… ${pct}%`;
        speechActions.append(el("progress", { max: 100, value: pct }));
        return true;
      }
      if (!sp.binary) speechLine.textContent = "Optional: to talk instead of type, install whisper.cpp with Homebrew (brew install whisper-cpp). You can do this later from Settings → Microphone.";
      else if (!sp.selected) {
        speechLine.textContent = "Download the speech model so JARVIS can understand you (one time, about 142 MB, stays on this computer).";
        speechActions.append(
          el("button", {
            type: "button",
            className: "outline",
            textContent: "Download speech model",
            onclick: async () => {
              await postJSON(api, "/api/speech/download", { name: settingsUI.info.settings.speechModel }).catch((e) => (speechLine.textContent = e.message));
              renderSpeech();
            },
          }),
        );
      } else speechLine.textContent = "✓ Speech recognition is ready. It runs on this computer.";
      return false;
    };
    frame(
      "Talk to JARVIS",
      "Voice is optional. Your speech is turned into text on this computer; only the text is sent to the AI.",
      el("div", { className: "setup-body" }, el("div", { className: "test-row" }, allow, preview), mic, speechLine, speechActions),
    );
    if (await renderSpeech()) poll = setInterval(async () => !(await renderSpeech()) && clearInterval(poll), 1000);
  }

  function test() {
    const out = el("p", { role: "status", className: "setup-status" });
    const run = el("button", {
      type: "button",
      className: "signin",
      textContent: "Send a test message",
      onclick: async () => {
        run.disabled = true;
        out.textContent = "Testing…";
        try {
          const r = await postJSON(api, "/api/test-connection", { model: document.querySelector("#model").value });
          out.textContent = `✓ It works. ${r.model} replied in ${(r.ms / 1000).toFixed(1)} seconds.`;
          out.dataset.ok = "true";
        } catch (e) {
          out.textContent = "✗ " + e.message + " — go Back to fix the connection, or skip and fix it later in Settings.";
          out.dataset.ok = "false";
        } finally {
          run.disabled = false;
        }
      },
    });
    const s = getStatus();
    frame(
      "Test the connection",
      s.connected ? "Send one tiny request to make sure everything works." : "No AI is connected yet. Go back to connect one, or skip and do it later.",
      el("div", { className: "setup-body" }, s.connected ? run : null, out),
    );
  }

  function done() {
    const mod = /Mac/.test(navigator.platform) ? "⌘" : "Ctrl";
    frame(
      "You’re all set",
      "Ask anything — type below, or press the microphone and talk.",
      el(
        "div",
        { className: "setup-body" },
        el(
          "ul",
          { className: "setup-tips" },
          el("li", { textContent: "“Remember that I prefer short answers.” — JARVIS saves it to Memory." }),
          el("li", { textContent: "“Save this as a note.” · “Find my conversation about Python.”" }),
          el("li", { textContent: `${mod}+K search conversations · ${mod}+Shift+O new chat · Esc stops a reply` }),
        ),
      ),
      { next: "Start using JARVIS", skip: false },
    );
  }

  async function finish() {
    clearInterval(poll);
    try {
      await settingsUI.saveSettings({ setupComplete: true });
    } catch {}
    try {
      localStorage.setItem("jarvis.setupComplete", "1");
    } catch {}
    dialog.close();
    refresh({ quiet: true });
    document.querySelector("#prompt")?.focus();
  }

  return {
    open(from = 0) {
      if (!dialog.open) dialog.showModal();
      go(from);
    },
    get isOpen() {
      return dialog.open;
    },
  };
}
