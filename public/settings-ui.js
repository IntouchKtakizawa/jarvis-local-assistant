// Settings dialog: AI connection, model, voice, microphone, personalisation,
// privacy (Basic) and diagnostics, performance, model parameters (Advanced).
const $ = (s) => document.querySelector(s);
const NOVELTY = new Set(
  "Albert,Bad News,Bahh,Bells,Boing,Bubbles,Cellos,Good News,Jester,Organ,Superstar,Trinoids,Whisper,Wobble,Zarvox,Junior,Ralph,Fred,Kathy".split(","),
);
const local = {
  get: (k, d) => {
    try {
      return localStorage.getItem("jarvis." + k) ?? d;
    } catch {
      return d;
    }
  },
  set: (k, v) => {
    try {
      localStorage.setItem("jarvis." + k, v);
    } catch {}
  },
};

export async function postJSON(api, path, data = {}) {
  const r = await api(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  const result = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(result.error || `Request failed (${r.status})`), { code: result.code });
  return result;
}

export function initSettings({ api, refresh, speak, stopSpeech, workspaceUI, getStatus, isHosted, onPreferences, openSetup }) {
  let info = null;
  let pollTimer = null;

  // ── Tabs ──
  for (const [tab, panel] of [
    ["#tab-basic", "#settings-basic"],
    ["#tab-advanced", "#settings-advanced"],
  ])
    $(tab).addEventListener("click", () => showTab(tab === "#tab-advanced" ? "advanced" : "basic"));
  function showTab(name) {
    const adv = name === "advanced";
    $("#tab-basic").setAttribute("aria-selected", String(!adv));
    $("#tab-advanced").setAttribute("aria-selected", String(adv));
    $("#settings-basic").hidden = adv;
    $("#settings-advanced").hidden = !adv;
    if (adv && !$("#diagnostics").dataset.ran) runDiagnostics();
  }
  $("#settings-tabs-keys")?.remove();
  $(".settings-tabs").addEventListener("keydown", (e) => {
    if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      const adv = $("#tab-basic").getAttribute("aria-selected") === "true";
      showTab(adv ? "advanced" : "basic");
      $(adv ? "#tab-advanced" : "#tab-basic").focus();
    }
  });
  for (const proxy of document.querySelectorAll("[data-proxy]"))
    proxy.addEventListener("click", () => $("#" + proxy.dataset.proxy).click());

  // ── Load ──
  async function load() {
    if (isHosted) {
      // The website can only chat through a paired Mac; these need the local app.
      for (const id of [
        "#section-connection .provider-choice",
        "#test-connection",
        "#copy-workspace",
        "#export-data",
        "#speech-card",
        "#tab-advanced",
      ])
        $(id)?.setAttribute("hidden", "");
      if (!$("#hosted-note")) {
        const note = document.createElement("p");
        note.id = "hosted-note";
        note.className = "fine";
        note.textContent =
          "You’re using the JARVIS website. AI connection, speech recognition, diagnostics and data export are managed in the JARVIS app on your Mac (http://127.0.0.1:3210).";
        $("#settings-basic").prepend(note);
      }
      return null;
    }
    const r = await api("/api/settings");
    if (!r.ok) throw new Error("Settings could not be loaded.");
    info = await r.json();
    render();
    return info;
  }
  function render() {
    if (!info) return;
    const s = info.settings;
    for (const radio of document.querySelectorAll('input[name="provider"]')) radio.checked = radio.value === s.provider;
    $("#account-card").hidden = s.provider !== "chatgpt";
    $("#ollama-card").hidden = s.provider !== "ollama";
    renderOllama();
    // Voices: real voices first, preferring the user's language.
    const voices = info.voices.filter((v) => !NOVELTY.has(v.name));
    const select = $("#voice-select");
    select.replaceChildren();
    const lang = (navigator.language || "en").slice(0, 2);
    const groups = [
      ["Suggested", voices.filter((v) => v.locale.startsWith(lang))],
      ["Other languages", voices.filter((v) => !v.locale.startsWith(lang))],
    ];
    for (const [label, list] of groups) {
      if (!list.length) continue;
      const g = document.createElement("optgroup");
      g.label = label;
      for (const v of list) {
        const o = document.createElement("option");
        o.value = v.name;
        o.textContent = `${v.name.replace(/ \(.+\)$/, "")} · ${v.locale}`;
        g.append(o);
      }
      select.append(g);
    }
    if (!voices.some((v) => v.name === s.ttsVoice)) {
      const o = document.createElement("option");
      o.value = s.ttsVoice;
      o.textContent = s.ttsVoice;
      select.prepend(o);
    }
    select.value = s.ttsVoice;
    select.disabled = !voices.length;
    $("#voice-rate").value = s.ttsRate;
    $("#rate-out").textContent = s.ttsRate;
    $("#voice-volume").value = local.get("volume", "1");
    $("#volume-out").textContent = Math.round(Number($("#voice-volume").value) * 100) + "%";
    $("#silence").value = local.get("silence", "1.2");
    $("#silence-out").textContent = Number($("#silence").value).toFixed(1) + " s";
    renderSpeech();
    // Advanced
    $("#speech-model").replaceChildren(
      ...info.speech.catalogue.map((m) => {
        const o = document.createElement("option");
        const have = info.speech.models.some((x) => x.name === m.name);
        o.value = m.name;
        o.textContent = `${m.label} · ${m.mb} MB${have ? " · downloaded" : ""}`;
        return o;
      }),
    );
    $("#speech-model").value = s.speechModel;
    $("#speech-idle").value = String(s.speechIdleMinutes);
    $("#ollama-temp").value = s.ollamaTemperature ?? "";
    $("#ollama-ctx").value = s.ollamaContext ?? "";
    $("#ollama-url").value = s.ollamaUrl;
    $("#section-model-params").classList.toggle("muted", s.provider !== "ollama");
    const facts = [
      ["Version", info.version],
      ["Address", location.origin],
      ["Private data folder", info.dataDir],
      ["System", `${info.platform} · ${info.arch}`],
    ];
    $("#backend-facts").replaceChildren(
      ...facts.flatMap(([k, v]) => {
        const dt = document.createElement("dt"),
          dd = document.createElement("dd");
        dt.textContent = k;
        dd.textContent = v;
        return [dt, dd];
      }),
    );
    renderPreferences();
  }
  function renderOllama() {
    const o = info?.ollama;
    if (!o) return;
    const status = getStatus();
    const summary = $("#ollama-summary");
    $("#ollama-steps").hidden = Boolean(o.running && status.models?.length);
    if (!o.installed) summary.textContent = "Ollama isn’t installed yet. It’s free and takes about five minutes to set up:";
    else if (!o.running) summary.textContent = "Ollama is installed but not running. Open the Ollama app, then press Reconnect.";
    else if (!status.models?.length) summary.textContent = `Ollama ${o.running} is running, but no models are downloaded yet:`;
    else summary.textContent = `Ollama ${o.running} is running with ${status.models.length} model${status.models.length === 1 ? "" : "s"}.`;
  }
  function renderSpeech() {
    const sp = info.speech;
    const actions = $("#speech-actions");
    actions.replaceChildren();
    const button = (text, fn, cls = "outline") => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = cls;
      b.textContent = text;
      b.addEventListener("click", fn);
      actions.append(b);
      return b;
    };
    const summary = $("#speech-summary");
    clearTimeout(pollTimer);
    if (sp.download?.state === "downloading") {
      const pct = sp.download.total ? Math.round((100 * sp.download.received) / sp.download.total) : 0;
      summary.textContent = `Downloading speech model… ${pct}% (${Math.round(sp.download.received / 1048576)} MB)`;
      const bar = document.createElement("progress");
      bar.max = 100;
      bar.value = pct;
      actions.append(bar);
      button("Cancel", () => postJSON(api, "/api/speech/cancel").then(load), "text-button");
      pollTimer = setTimeout(() => load().catch(() => {}), 1000);
      return;
    }
    if (sp.running) summary.textContent = `Speech recognition is running${sp.managed ? "" : " (started outside JARVIS)"} · ${sp.selected || "external model"}.`;
    else if (!sp.binary) {
      summary.innerHTML = "";
      summary.append(
        "Talking to JARVIS needs the free whisper.cpp recogniser. With Homebrew installed, run this once in Terminal, then press Reconnect:",
      );
      const code = document.createElement("code");
      code.className = "copy-command";
      code.textContent = "brew install whisper-cpp";
      summary.append(document.createElement("br"), code);
      button("Copy command", async (e) => {
        await navigator.clipboard?.writeText("brew install whisper-cpp").catch(() => {});
        e.target.textContent = "Copied";
      });
      const a = document.createElement("a");
      a.href = "https://brew.sh";
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      a.textContent = "Get Homebrew ↗";
      actions.append(a);
      return;
    } else if (!sp.selected) summary.textContent = "Speech recognition is installed. Download a speech model to start (one time, about 142 MB).";
    else summary.textContent = `Ready · starts automatically when you use the microphone (${sp.selected}).`;
    if (sp.download?.state === "failed") summary.textContent += ` Last download failed: ${sp.download.error}`;
    if (sp.error && !sp.running) summary.textContent += ` Last error: ${sp.error}`;
    const wanted = info.settings.speechModel;
    if (!sp.models.some((m) => m.name === wanted))
      button(`Download speech model (${info.speech.catalogue.find((m) => m.name === wanted)?.mb || 142} MB)`, async () => {
        try {
          await postJSON(api, "/api/speech/download", { name: wanted });
        } catch (e) {
          summary.textContent = e.message;
        }
        load();
      });
    if (sp.selected && !sp.running)
      button("Start now", async (e) => {
        e.target.disabled = true;
        e.target.textContent = "Starting…";
        try {
          await postJSON(api, "/api/speech/start");
        } catch (err) {
          summary.textContent = err.message;
        }
        await load();
        refresh({ quiet: true });
      });
    if (sp.running && sp.managed)
      button("Stop to free memory", async () => {
        await postJSON(api, "/api/speech/stop");
        load();
      }, "text-button");
  }

  // ── Provider switching ──
  for (const radio of document.querySelectorAll('input[name="provider"]'))
    radio.addEventListener("change", async () => {
      const previous = info?.settings.provider;
      try {
        await saveSettings({ provider: radio.value });
        await refresh();
        await workspaceUI.refresh().catch(() => {});
        await checkCopySources();
        $("#test-result").textContent = radio.value === "ollama" ? "Switched to the local model." : "Switched to ChatGPT.";
      } catch (e) {
        $("#test-result").textContent = e.message;
        for (const r of document.querySelectorAll('input[name="provider"]')) r.checked = r.value === previous;
      }
    });
  async function saveSettings(patch) {
    const { settings } = await postJSON(api, "/api/settings", patch);
    if (info) info.settings = settings;
    render();
    return settings;
  }
  async function checkCopySources() {
    if (isHosted) return;
    try {
      const r = await api("/api/workspace/sources");
      const { sources } = await r.json();
      const button = $("#copy-workspace");
      button.hidden = !sources.length;
      button.onclick = async () => {
        const pick = sources.length === 1 ? sources[0] : sources.find((s) => confirm(`Copy from ${s.label}? (${s.chats} conversations, ${s.memory} memories, ${s.notes} notes)`));
        if (!pick) return;
        if (sources.length === 1 && !confirm(`Copy ${pick.chats} conversations, ${pick.memory} memories and ${pick.notes} notes from ${pick.label}? Nothing is removed from either workspace.`)) return;
        try {
          const c = await postJSON(api, "/api/workspace/copy", { from: pick.id });
          $("#test-result").textContent = `Copied ${c.chats} conversations, ${c.memory} memories, ${c.notes} notes and ${c.projects} projects.`;
          workspaceUI.refresh().catch(() => {});
        } catch (e) {
          $("#test-result").textContent = e.message;
        }
      };
    } catch {}
  }

  // ── Test connection ──
  $("#test-connection").addEventListener("click", async () => {
    const out = $("#test-result");
    const button = $("#test-connection");
    button.disabled = true;
    out.textContent = "Testing… sending a one-word request to the model.";
    try {
      const r = await postJSON(api, "/api/test-connection", { model: $("#model").value });
      out.textContent = r.ok
        ? `✓ Connected · ${r.model} answered in ${(r.ms / 1000).toFixed(1)} s.`
        : "The model answered with an empty reply. Try another model.";
      out.dataset.ok = String(r.ok);
    } catch (e) {
      out.textContent = "✗ " + (e.name === "TypeError" ? "JARVIS couldn’t reach its local service." : e.message);
      out.dataset.ok = "false";
    } finally {
      button.disabled = false;
    }
  });

  // ── Voice ──
  $("#voice-select").addEventListener("change", () => saveSettings({ ttsVoice: $("#voice-select").value }).catch(() => {}));
  $("#voice-rate").addEventListener("input", () => ($("#rate-out").textContent = $("#voice-rate").value));
  $("#voice-rate").addEventListener("change", () => saveSettings({ ttsRate: Number($("#voice-rate").value) }).catch(() => {}));
  $("#voice-volume").addEventListener("input", () => {
    $("#volume-out").textContent = Math.round(Number($("#voice-volume").value) * 100) + "%";
    local.set("volume", $("#voice-volume").value);
  });

  // ── Microphone ──
  $("#silence").addEventListener("input", () => {
    $("#silence-out").textContent = Number($("#silence").value).toFixed(1) + " s";
    local.set("silence", $("#silence").value);
  });
  $("#mic-select").addEventListener("change", () => local.set("mic", $("#mic-select").value));
  async function listMicrophones() {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    const devices = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "audioinput");
    const select = $("#mic-select");
    const chosen = local.get("mic", "");
    select.replaceChildren(new Option("System default", ""));
    devices
      .filter((d) => d.deviceId && d.deviceId !== "default")
      .forEach((d, i) => select.append(new Option(d.label || `Microphone ${i + 1}`, d.deviceId)));
    select.value = [...select.options].some((o) => o.value === chosen) ? chosen : "";
  }
  navigator.mediaDevices?.addEventListener?.("devicechange", () => listMicrophones().catch(() => {}));
  $("#test-mic").addEventListener("click", async () => {
    const out = $("#mic-result");
    const meter = $("#mic-meter");
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: micConstraints() });
    } catch (e) {
      out.textContent = micError(e);
      return;
    }
    await listMicrophones().catch(() => {});
    out.textContent = "Listening for 3 seconds — say something…";
    const ctx = new AudioContext();
    const analyser = ctx.createAnalyser();
    ctx.createMediaStreamSource(stream).connect(analyser);
    const data = new Float32Array(analyser.fftSize);
    let peak = 0;
    const end = performance.now() + 3000;
    await new Promise((resolve) => {
      const tick = () => {
        analyser.getFloatTimeDomainData(data);
        let sum = 0;
        for (const v of data) sum += v * v;
        const level = Math.sqrt(sum / data.length);
        peak = Math.max(peak, level);
        meter.value = Math.min(1, level * 8);
        if (performance.now() < end) requestAnimationFrame(tick);
        else resolve();
      };
      tick();
    });
    stream.getTracks().forEach((t) => t.stop());
    await ctx.close();
    meter.value = 0;
    out.textContent =
      peak > 0.02
        ? "✓ Your microphone works. The microphone is now off."
        : "We couldn’t hear anything. Check the microphone choice above and your Mac’s input volume (System Settings → Sound).";
  });

  // ── Preferences ──
  function renderPreferences() {
    const p = workspaceUI.state.preferences || {};
    $("#pref-name").value = p.name || "";
    $("#pref-length").value = p.length || "balanced";
    $("#pref-style").value = p.style || "friendly";
    $("#pref-language").value = p.language || "";
  }
  $("#prefs-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      await workspaceUI.action({
        action: "savePreferences",
        preferences: {
          name: $("#pref-name").value,
          length: $("#pref-length").value,
          style: $("#pref-style").value,
          language: $("#pref-language").value,
        },
      });
      await workspaceUI.refresh();
      onPreferences();
      $("#prefs-result").textContent = "Saved.";
    } catch (err) {
      $("#prefs-result").textContent = err.message;
    }
  });

  // ── Privacy ──
  $("#open-memory").addEventListener("click", () => {
    $("#settings").close();
    workspaceUI.open("memory");
  });
  $("#delete-all-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      await workspaceUI.action({ action: "deleteAll", confirm: $("#delete-confirm").value.trim() });
      $("#delete-confirm").value = "";
      $("#delete-result").textContent = "Everything in this workspace was deleted.";
      await workspaceUI.refresh();
      onPreferences();
      $("#clear").click();
    } catch (err) {
      $("#delete-result").textContent = err.message;
    }
  });

  // ── Diagnostics ──
  $("#run-diagnostics").addEventListener("click", runDiagnostics);
  async function runDiagnostics() {
    const list = $("#diagnostics");
    list.dataset.ran = "1";
    list.replaceChildren(Object.assign(document.createElement("li"), { textContent: "Checking…" }));
    try {
      const r = await api("/api/diagnostics");
      const report = await r.json();
      list.replaceChildren(
        ...report.results.map((c) => {
          const li = document.createElement("li");
          li.dataset.status = c.status;
          const dot = document.createElement("i");
          dot.setAttribute("aria-hidden", "true");
          const label = document.createElement("b");
          label.textContent = c.label;
          const detail = document.createElement("span");
          detail.textContent = c.detail;
          li.append(dot, label, detail);
          if (c.fix) {
            const fix = document.createElement("small");
            fix.textContent = c.fix;
            li.append(fix);
          }
          const sr = document.createElement("span");
          sr.className = "sr-only";
          sr.textContent = ` (${c.status})`;
          label.append(sr);
          return li;
        }),
      );
      $("#diag-time").textContent = "CHECKED " + new Date(report.ranAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    } catch (e) {
      list.replaceChildren(
        Object.assign(document.createElement("li"), {
          textContent: "JARVIS couldn’t reach its local service. Start JARVIS again, then press Reconnect.",
        }),
      );
      list.firstChild.dataset.status = "error";
    }
  }

  // ── Advanced ──
  $("#speech-model").addEventListener("change", () => saveSettings({ speechModel: $("#speech-model").value }).catch(() => {}));
  $("#speech-idle").addEventListener("change", () => saveSettings({ speechIdleMinutes: Number($("#speech-idle").value) }).catch(() => {}));
  $("#save-advanced").addEventListener("click", async () => {
    try {
      await saveSettings({
        ollamaTemperature: $("#ollama-temp").value === "" ? null : Number($("#ollama-temp").value),
        ollamaContext: $("#ollama-ctx").value === "" ? null : Number($("#ollama-ctx").value),
        ollamaUrl: $("#ollama-url").value.trim() || "http://127.0.0.1:11434",
      });
      $("#advanced-result").textContent = "Saved.";
      refresh({ quiet: true });
    } catch (e) {
      $("#advanced-result").textContent = e.message;
    }
  });
  $("#open-activity").addEventListener("click", () => {
    $("#settings").close();
    workspaceUI.open("activity");
  });
  $("#rerun-setup").addEventListener("click", () => {
    $("#settings").close();
    openSetup();
  });

  $("#settings").addEventListener("close", () => clearTimeout(pollTimer));
  const open = $("#settings").showModal.bind($("#settings"));
  $("#settings").showModal = () => {
    open();
    load().catch(() => {});
    listMicrophones().catch(() => {});
    checkCopySources();
  };

  return {
    load,
    render,
    saveSettings,
    showTab,
    runDiagnostics,
    get info() {
      return info;
    },
    renderOllama: () => info && renderOllama(),
    renderPreferences,
    listMicrophones,
  };
}

export function micConstraints() {
  const id = local.get("mic", "");
  return {
    channelCount: 1,
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
    ...(id ? { deviceId: { exact: id } } : {}),
  };
}
export function silenceMs() {
  return Math.round(Number(local.get("silence", "1.2")) * 1000) || 1200;
}
export function voiceVolume() {
  return Math.min(1, Math.max(0, Number(local.get("volume", "1")))) || 1;
}
export function micError(e) {
  if (e?.name === "NotAllowedError" || e?.name === "SecurityError")
    return "Microphone access is blocked. Allow it in your browser’s site settings (and System Settings → Privacy & Security → Microphone for your browser), then try again.";
  if (e?.name === "NotFoundError" || e?.name === "OverconstrainedError")
    return "No microphone was found. Connect one, or choose another in Settings → Microphone.";
  if (e?.name === "NotReadableError")
    return "Another app is using the microphone. Close it and try again.";
  return "The microphone couldn’t start: " + (e?.message || e);
}
