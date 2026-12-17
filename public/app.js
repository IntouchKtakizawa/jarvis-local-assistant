import { initFloatingUI } from "./floating-ui.js";
import { apiFetch, isHosted, initConnection } from "./connection.js";
import { initWorkspace, renderResult } from "./workspace-ui.js";
import { renderMessage } from "./message-ui.js";
import { copyText, flash, autoTitle, explainError } from "./chat-tools.js";
import { initSettings, micConstraints, silenceMs, voiceVolume, micError } from "./settings-ui.js";
import { initSetup } from "./setup-ui.js";
import { createVAD, speechChunks } from "./voice-core.js";
import { renderMap } from "./map-ui.js";
import { renderPlanner } from "./planner-ui.js";
import { renderWeather } from "./weather-ui.js";
import { renderInformation } from "./information-ui.js";
const $ = (s) => document.querySelector(s);
const micIcon = $("#mic").innerHTML;
const welcomeTemplate = $("#welcome").cloneNode(true);
let visualContext = true,
  scrollFrame = null,
  followOutput = true;
const connection = initConnection();
const floatingUI = initFloatingUI();
let authPolling = null,
  authWorking = false,
  activeAccount = null;
let liveMode = false,
  liveTimer = null,
  liveMisses = 0,
  errorTimer = null;
let transcript = [],
  conversationId = null,
  restoring = false,
  workspaceUI,
  settingsUI,
  setupUI;
let history = [],
  status = {},
  busy = false,
  controller,
  audio,
  audioURL,
  speechController,
  speechEpoch = 0,
  recording = null,
  recordStarting = false;
// The server budgets model context; the client only bounds request size.
const MAX_SENT_MESSAGES = 400;
const views = [];
const store = {
  get(key) {
    try {
      return localStorage.getItem("jarvis." + key);
    } catch {
      return null;
    }
  },
  set(key, value) {
    try {
      if (value === null || value === "") localStorage.removeItem("jarvis." + key);
      else localStorage.setItem("jarvis." + key, value);
    } catch {}
  },
};
function draftKey() {
  return "draft." + (conversationId || "new") + "." + (activeAccount || "local");
}
function modelKey() {
  return "model." + (status.provider || "chatgpt");
}
function preferences() {
  return workspaceUI?.state?.preferences || {};
}
function displayName() {
  return (preferences().name || "").trim();
}
function applyName() {
  const name = displayName();
  states.idle[1] = name ? `Right here, ${name}.` : "Right here.";
  const heading = document.querySelector("#hero-welcome h1 span");
  if (heading) heading.textContent = name ? `${name}?` : "";
  const h1 = document.querySelector("#hero-welcome h1");
  if (h1?.firstChild?.nodeType === 3)
    h1.firstChild.textContent = name ? "What’s on your mind" : "What’s on your mind?"; // the stylesheet adds ", " before the name
  const owner = document.querySelector("#workspace-owner");
  if (owner) owner.textContent = name ? `${name}’s workspace` : "Your workspace";
  const avatar = document.querySelector("#workspace-avatar");
  if (avatar) avatar.textContent = (name || "J").charAt(0).toUpperCase();
  for (const label of document.querySelectorAll(".message.user .message-label"))
    label.textContent = (name || "You").toUpperCase();
}
const states = {
  idle: [
    "READY WHEN YOU ARE",
    "Right here.",
    "Talk naturally. I’ll take it from here.",
  ],
  offline: [
    "LET’S CONNECT",
    "Your copilot is here.",
    "Connect your intelligence in Settings to start chatting.",
  ],
  thinking: ["THINKING", "On it.", "Give me a moment to think this through."],
  listening: [
    "LISTENING",
    "Go ahead. I’m listening.",
    "Click the microphone again to finish.",
  ],
  transcribing: [
    "TRANSCRIBING",
    "Turning voice into thought.",
    "Processing your recording with whisper.cpp.",
  ],
  speaking: [
    "SPEAKING",
    "A thought, out loud.",
    "Your local assistant is speaking.",
  ],
  error: ["NEEDS ATTENTION", "Something went wrong.", ""],
};
function state(name) {
  clearTimeout(errorTimer);
  document.body.dataset.state = name;
  $("#talk-label").textContent =
    name === "listening"
      ? "Finish recording"
      : name === "transcribing"
        ? "Transcribing…"
        : name === "thinking"
          ? "Thinking…"
          : "Talk to JARVIS";
  $("#voice-stop").hidden = name !== "speaking";
  const s = states[name];
  $("#state").textContent = s[0];
  $("#hud-state").textContent = s[0];
  $("#state-title").textContent = s[1];
  $("#state-detail").textContent =
    name === "listening"
      ? liveMode
        ? "Speak naturally — I’ll send it when you pause."
        : "Click the microphone again to finish."
      : s[2];
}
function rest() {
  state(status.connected ? "idle" : "offline");
}
// Voice problems get a visible Error state with the reason, then settle back.
function voiceError(message) {
  state("error");
  $("#state-detail").textContent = message;
  notice(message);
  errorTimer = setTimeout(() => {
    if (document.body.dataset.state === "error") rest();
  }, 6000);
}
function notice(text = "") {
  $("#notice").textContent = text;
}
function log(text) {
  const li = document.createElement("li");
  li.textContent = text;
  const t = document.createElement("time");
  t.textContent = new Date().toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
  });
  li.append(t);
  $("#activity").prepend(li);
  while ($("#activity").children.length > 12) $("#activity").lastChild.remove();
}
function clock() {
  $("#clock").textContent =
    new Date().toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }) + " / LOCAL";
}
clock();
setInterval(clock, 1000);
for (let i = 0; i < 39; i++) {
  const bar = document.createElement("i");
  bar.style.setProperty("--h", `${5 + Math.sin(i * 0.7) ** 2 * 20}px`);
  bar.style.setProperty("--delay", `${(i % 7) * 0.1}s`);
  $(".wave").append(bar);
}
async function refresh({ quiet = false } = {}) {
  $("#refresh").disabled = true;
  try {
    const response = await apiFetch("/api/status");
    if (!response.ok) throw new Error("App connection unavailable");
    const next = await response.json();
    const nextAccount =
      next.provider === "ollama" ? "ollama-local" : next.auth.activeId;
    if (activeAccount && activeAccount !== nextAccount) {
      history = [];
      transcript = [];
      conversationId = null;
      disposePanels();
      $("#messages").replaceChildren();
  views.length = 0;
      message("assistant", "Account changed. A fresh conversation is ready.");
    }
    activeAccount = nextAccount;
    floatingUI.setAccount(activeAccount || "guest");
    status = next;
    document.body.dataset.connected = String(status.connected);
    const selectedAccount = $("#account").value;
    const current = $("#model").value;
    $("#model").replaceChildren();
    for (const model of status.models) {
      const option = document.createElement("option");
      option.value = model.id;
      option.textContent = model.name + (model.recommended ? " — recommended" : "");
      $("#model").append(option);
    }
    if (!status.models.length) {
      const option = document.createElement("option");
      option.textContent = "Connect to load models";
      option.value = "";
      $("#model").append(option);
    }
    const remembered = store.get(modelKey());
    $("#model").value = status.models.some((m) => m.id === current)
      ? current
      : status.models.some((m) => m.id === remembered)
        ? remembered
        : status.models.some((m) => m.id === status.defaultModel)
          ? status.defaultModel
          : $("#model").options[0].value;
    const cloud = status.provider === "chatgpt",
      auth = status.auth;
    const chosen = status.models.find((m) => m.id === $("#model").value);
    const recommended = status.models.find((m) => m.recommended);
    $("#model-hint").textContent = !status.models.length
      ? "Connect an AI above to choose a model."
      : chosen?.large
        ? "This model is large and may be slow or run out of memory on an 8 GB computer."
        : recommended && recommended !== chosen
          ? `Recommended: ${recommended.name}.`
          : "Your choice is remembered.";
    settingsUI?.renderOllama();
    $(".privacy").textContent = cloud
      ? "YOUR ACCOUNT · LOCAL VOICE"
      : "LOCAL AI · LOCAL VOICE";
    $("#model-short").textContent =
      $("#model").selectedOptions[0]?.textContent && $("#model").value
        ? $("#model").selectedOptions[0].textContent
        : "Connect a model";
    $(".core-bottom span").textContent = cloud
      ? "CHATGPT INFERENCE"
      : "ON-DEVICE PROCESSING";
    $(".local-note p").textContent = cloud
      ? "AI replies come from OpenAI using your ChatGPT plan. Speech recognition and the assistant’s voice run on this computer."
      : "Everything runs on this computer: the AI model (Ollama), speech recognition and the voice. Only web search, weather, maps and images use the internet.";
    $("#account-card").hidden = !cloud;
    $("#ollama-card").hidden = cloud;
    $("#connect-banner").hidden = !cloud || (auth.signedIn && auth.planEnabled);
    $("#connect").textContent = auth.pending
      ? "Continue sign-in ↗"
      : "Continue with ChatGPT";
    $("#intelligence-label").textContent = cloud
      ? "ChatGPT intelligence"
      : "Local intelligence";
    $("#ollama-state").textContent = cloud
      ? status.connected
        ? "Connected · ChatGPT plan"
        : auth.signedIn
          ? auth.planEnabled
            ? "Signed in · models unavailable"
            : "Plan permission required"
          : "Not signed in"
      : status.connected
        ? "Ollama · on this device"
        : "Ollama offline";
    $("#auth-summary").textContent = auth.pending
      ? "A sign-in is waiting. Continue below, or cancel to start again."
      : auth.signedIn
        ? auth.planEnabled
          ? "Your ChatGPT plan is connected."
          : "Signed in. Enable plan usage to chat."
        : "Use your ChatGPT plan. No API key needed.";
    $("#account").replaceChildren();
    for (const account of auth.accounts) {
      const option = document.createElement("option");
      option.value = account.id;
      option.textContent = account.label;
      $("#account").append(option);
    }
    const add = document.createElement("option");
    add.value = "new";
    add.textContent = "Add another ChatGPT account";
    $("#account").append(add);
    $("#account").value =
      selectedAccount === "new" ? "new" : auth.activeId || "new";
    $("#sign-in").textContent = auth.pending
      ? "Continue sign-in ↗"
      : auth.signedIn && auth.planEnabled
        ? "Sign in again with ChatGPT"
        : "Continue with ChatGPT";
    $("#account").disabled = isHosted;
    $("#sign-out").hidden = isHosted || !auth.signedIn;
    $("#cancel-login").hidden = !auth.pending;
    $("#plan-indicator").hidden = !cloud || !auth.signedIn || !auth.planEnabled;
    if (!auth.pending) {
      $("#sign-in-link").hidden = true;
      clearInterval(authPolling);
      authPolling = null;
    }
    if (
      !isHosted &&
      auth.welcomeRequired &&
      auth.planEnabled &&
      !$("#plan-welcome").open
    ) {
      $("#settings").close();
      $("#plan-welcome").showModal();
    }
    $("#stt-state").textContent = status.speech?.running
      ? "Listening ready"
      : status.stt
        ? "Ready · starts on use"
        : status.speech?.binary
          ? "Needs a speech model"
          : "Not installed";
    $("#tts-state").textContent = status.tts
      ? status.ttsProvider === "macos"
        ? "macOS · British English"
        : "Piper · local voice"
      : "Not configured";
    for (const [id, ok] of [
      ["ollama", status.connected],
      ["stt", status.stt],
      ["tts", status.tts],
    ])
      $(`#${id}-dot`).classList.toggle("ok", Boolean(ok));
    $("#test-voice").disabled = !status.tts;
    $("#auto-speak").disabled = liveMode || !status.tts;
    updateControls();
    if (!busy && !recording && !speechController) rest();
    if (!quiet)
      log(
        status.connected
          ? "Intelligence connection checked"
          : "Waiting for intelligence connection",
      );
    if (status.error) notice(status.error.message);
    else if (auth.error) notice(auth.error);
    else if (auth.pending)
      notice(
        "Use Continue sign-in above to reopen OpenAI, or cancel in Settings.",
      );
    else if (cloud && !auth.signedIn) notice();
    else if (cloud && !auth.planEnabled)
      notice("Sign in again and enable ChatGPT plan usage.");
    else if (!quiet) notice();
  } catch (e) {
    status.connected = false;
    updateControls();
    rest();
    if (isHosted) {
      $("#connect-banner").hidden = true;
      $("#state").textContent = "CONNECT YOUR MAC";
      $("#hud-state").textContent = "CONNECT YOUR MAC";
      notice("Click Connect to Mac to pair this website with Jarvis.");
    } else notice(e.message);
    if (!quiet) log("Connection check failed");
  } finally {
    $("#refresh").disabled = false;
  }
}
function updateControls() {
  $("#memory-count").textContent =
    String(Math.ceil(history.length / 2)).padStart(2, "0");
  $("#send").disabled =
    busy ||
    !!recording ||
    recordStarting ||
    authWorking ||
    status.auth?.pending ||
    !status.connected;
  $("#model").disabled = busy || !status.connected;
  $("#clear").disabled = busy || !!recording || liveMode;
  $("#mic").disabled = (busy && !recording) || recordStarting;
  $("#stop").hidden = !busy;
  $("#send").hidden = busy;
  for (const id of ["connect", "sign-in"])
    $("#" + id).disabled = busy || !!recording || authWorking;
  for (const id of ["sign-out", "account"])
    $("#" + id).disabled =
      busy || !!recording || authWorking || Boolean(status.auth?.pending);
  $("#cancel-login").disabled = authWorking;
  $("#talk").disabled = $("#mic").disabled;
  $("#visual-context").disabled = busy;
}
async function authAction(path, data = {}) {
  const response = await apiFetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error);
  return result;
}
$("#sign-in").addEventListener("click", async () => {
  if (isHosted) {
    connection.open();
    notice("Sign in using the local Jarvis app, then refresh this page.");
    return;
  }
  if (authWorking || busy || recording) return;
  stopSpeech();
  authWorking = true;
  updateControls();
  $("#auth-feedback").textContent = "Opening OpenAI sign-in…";
  try {
    const accountId = $("#account").value;
    const result = status.auth?.pending
      ? await authAction("/api/auth/resume")
      : await authAction("/api/auth/start", {
          accountId: accountId === "new" ? null : accountId,
        });
    const url = new URL(result.authUrl);
    if (url.origin !== "https://auth.openai.com")
      throw new Error("Unexpected sign-in destination.");
    const link = $("#sign-in-link");
    link.href = url.href;
    link.hidden = false;
    log("Opening official ChatGPT sign-in");
    window.location.assign(url.href);
  } catch (e) {
    $("#auth-feedback").textContent = e.message;
    notice(e.message);
    await refresh({ quiet: true });
  } finally {
    authWorking = false;
    updateControls();
  }
});
$("#connect").addEventListener("click", () => $("#sign-in").click());
$("#settings-open").addEventListener("click", () => $("#settings").showModal());
$("#model-short").addEventListener("click", () => $("#settings").showModal());
$("#view-toggle").addEventListener("click", () => {
  const voice = document.body.dataset.view !== "voice";
  document.body.dataset.view = voice ? "voice" : "chat";
  $("#view-toggle").setAttribute("aria-pressed", String(voice));
  $("#view-toggle").setAttribute(
    "aria-label",
    voice ? "Switch to chat view" : "Switch to voice view",
  );
});
$("#visual-context").addEventListener("click", () => {
  visualContext = !visualContext;
  store.set("internet", visualContext ? null : "off");
  $("#visual-context").setAttribute("aria-pressed", String(visualContext));
  notice(
    visualContext
      ? "Internet on: Jarvis can search public topics and read public HTTPS pages."
      : "Internet off. Replies use the model’s knowledge. Direct image search is still available.",
  );
});
$("#context-about").addEventListener("click", () => {
  $("#settings").showModal();
  $("#context-info").open = true;
  $("#context-info").scrollIntoView({ block: "center", behavior: "smooth" });
});
$("#messages").addEventListener(
  "scroll",
  () => {
    const m = $("#messages");
    followOutput = m.scrollHeight - m.scrollTop - m.clientHeight < 100;
  },
  { passive: true },
);
$("#memory-status").addEventListener("click", () => workspaceUI.open("memory"));
$("#chats-open").addEventListener("click", () => workspaceUI.open("chats"));
$("#memory-open").addEventListener("click", () => workspaceUI.open("memory"));
$("#workbench-open").addEventListener("click", () =>
  workspaceUI.open("addons"),
);
$("#settings-close").addEventListener("click", () => $("#settings").close());
$("#talk").addEventListener("click", () => $("#mic").click());
$("#voice-stop").addEventListener("click", () => {
  stopSpeech();
  rest();
  queueListen();
});
$("#cancel-login").addEventListener("click", async () => {
  try {
    await authAction("/api/auth/cancel");
    $("#auth-feedback").textContent = "Sign-in cancelled. You can start again.";
    notice("Sign-in cancelled.");
    await refresh({ quiet: true });
  } catch (e) {
    notice(e.message);
  }
});
$("#sign-out").addEventListener("click", async () => {
  authWorking = true;
  updateControls();
  stopSpeech();
  try {
    const result = await authAction("/api/auth/logout");
    history = [];
    transcript = [];
    conversationId = null;
    disposePanels();
    $("#messages").replaceChildren();
  views.length = 0;
    message("assistant", "Signed out. Your next session will start fresh.");
    await refresh({ quiet: true });
    notice(result.message);
    log("ChatGPT signed out");
  } catch (e) {
    notice(e.message);
  } finally {
    authWorking = false;
    updateControls();
  }
});
$("#account").addEventListener("change", async () => {
  if ($("#account").value === "new") {
    notice("Click Continue with ChatGPT to add this account.");
    return;
  }
  authWorking = true;
  updateControls();
  stopSpeech();
  try {
    await authAction("/api/auth/select", { id: $("#account").value });
    await refresh({ quiet: true });
  } catch (e) {
    notice(e.message);
  } finally {
    authWorking = false;
    updateControls();
  }
});
$("#welcome-dismiss").addEventListener("click", async () => {
  try {
    await authAction("/api/auth/welcome");
    $("#plan-welcome").close();
  } catch (e) {
    notice(e.message);
  }
});
function message(role, text) {
  const record = restoring ? null : { role, text, events: [] };
  if (record) transcript.push(record);
  document.body.dataset.conversation = "true";
  $("#welcome")?.remove();
  followOutput = true;
  const el = document.createElement("article");
  el.className = `message ${role}`;
  const label = document.createElement("div");
  label.className = "message-label";
  label.textContent = role === "user" ? (displayName() || "You").toUpperCase() : "JARVIS";
  const content = document.createElement("div");
  content.className = "message-content";
  content.textContent = text;
  const actions = document.createElement("div");
  actions.className = "message-actions";
  el.append(label, content, actions);
  $("#messages").append(el);
  scroll();
  const view = { el, content, actions, record };
  views.push(view);
  if (role === "user" && text) addUserActions(view);
  return view;
}
function actionButton(text, title, onclick) {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "message-action";
  b.textContent = text;
  // Visible text is the accessible name; the title adds a tooltip.
  b.title = title;
  b.addEventListener("click", onclick);
  return b;
}
function addUserActions(view) {
  view.actions.replaceChildren(
    actionButton("Copy", "Copy message", async (e) =>
      flash(e.currentTarget, (await copyText(view.record?.text ?? view.content.textContent)) ? "Copied" : "Copy failed"),
    ),
    actionButton("Edit", "Edit and resend", () => editMessage(view)),
  );
}
function addReplyActions(view, text) {
  const listen = actionButton("▷ Listen", "Read this reply aloud", () => {
    if (!busy && !recording) speak(text);
  });
  listen.classList.add("replay");
  view.actions.replaceChildren(
    actionButton("Copy", "Copy reply", async (e) =>
      flash(e.currentTarget, (await copyText(text)) ? "Copied" : "Copy failed"),
    ),
    actionButton("↻ Regenerate", "Ask again for a new reply", () => regenerate(view)),
    listen,
  );
}
// The k-th user turn on screen is the k-th user message in model history.
function userIndexBefore(record) {
  const i = transcript.indexOf(record);
  return i < 0 ? -1 : transcript.slice(0, i).filter((t) => t.role === "user").length;
}
function truncateFrom(record) {
  const i = transcript.indexOf(record);
  if (i < 0) return false;
  const k = userIndexBefore(record);
  let seen = 0,
    cut = history.length;
  for (let h = 0; h < history.length; h++)
    if (history[h].role === "user" && seen++ === k) {
      cut = h;
      break;
    }
  history = history.slice(0, cut);
  const removed = new Set(transcript.slice(i));
  transcript = transcript.slice(0, i);
  for (let v = views.length - 1; v >= 0; v--)
    if (removed.has(views[v].record)) {
      views[v].el.dispatchEvent(new Event("jarvis-dispose"));
      for (const card of views[v].el.querySelectorAll(".map-card,.planner-card"))
        card.dispatchEvent(new Event("jarvis-dispose"));
      views[v].el.remove();
      views.splice(v, 1);
    }
  return true;
}
function previousUser(record) {
  const i = transcript.indexOf(record);
  for (let j = i - 1; j >= 0; j--) if (transcript[j].role === "user") return transcript[j];
  return null;
}
function blockedReason() {
  if (busy || recording || recordStarting) return "Wait for the current reply to finish, or stop it first.";
  if (!status.connected) return "Connect an AI model in Settings first.";
  return "";
}
function regenerate(view) {
  const reason = blockedReason();
  if (reason) return notice(reason);
  const user = previousUser(view.record);
  if (!user) return;
  const text = user.text;
  truncateFrom(user);
  send(text);
}
function editMessage(view) {
  if (busy || recording) return notice("Wait for the current reply to finish, or stop it first.");
  if (view.el.querySelector(".edit-box")) return;
  const box = document.createElement("form");
  box.className = "edit-box";
  const area = document.createElement("textarea");
  area.value = view.record?.text ?? view.content.textContent;
  area.rows = Math.min(8, Math.max(2, area.value.split("\n").length));
  area.setAttribute("aria-label", "Edit your message");
  const save = document.createElement("button");
  save.className = "planner-add";
  save.textContent = "Send edited message";
  const cancel = document.createElement("button");
  cancel.type = "button";
  cancel.className = "text-button";
  cancel.textContent = "Cancel";
  box.append(area, save, cancel);
  view.content.hidden = true;
  view.actions.hidden = true;
  view.el.append(box);
  area.focus();
  const close = () => {
    box.remove();
    view.content.hidden = false;
    view.actions.hidden = false;
  };
  cancel.onclick = close;
  area.onkeydown = (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close();
    }
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      box.requestSubmit();
    }
  };
  box.onsubmit = (e) => {
    e.preventDefault();
    const text = area.value.trim();
    if (!text) return;
    const reason = blockedReason();
    if (reason) return notice(reason);
    if (!truncateFrom(view.record)) return close();
    send(text);
  };
}
function showFailure(view, error, text, { canRetry = true } = {}) {
  const info = explainError(error);
  view.el.classList.add("failed");
  const card = document.createElement("div");
  card.className = "error-card";
  card.setAttribute("role", "alert");
  const title = document.createElement("strong");
  title.textContent = info.title;
  const body = document.createElement("p");
  body.textContent = info.text;
  card.append(title, body);
  const row = document.createElement("div");
  row.className = "error-actions";
  const handlers = {
    retry: () => retry(view, text),
    reconnect: () => refresh().then(() => status.connected && notice("Reconnected.")),
    signin: () => $("#settings").showModal(),
    settings: () => $("#settings").showModal(),
    models: () => $("#settings").showModal(),
    newchat: () => $("#clear").click(),
  };
  if (info.action && handlers[info.action] && (info.action !== "retry" || canRetry))
    row.append(actionButton(info.label, info.label, handlers[info.action]));
  if (info.action !== "retry" && canRetry)
    row.append(actionButton("Retry", "Send this message again", () => retry(view, text)));
  if (info.detail) {
    const details = document.createElement("details");
    const summary = document.createElement("summary");
    summary.textContent = "Technical details";
    const pre = document.createElement("code");
    pre.textContent = info.detail;
    details.append(summary, pre);
    row.append(details);
  }
  card.append(row);
  view.content.after(card);
}
function retry(view, text) {
  const reason = blockedReason();
  if (reason) return notice(reason);
  const user = previousUser(view.record);
  // When tools already ran (a note saved, for example) keep that record so the
  // model knows; otherwise replace the failed exchange cleanly.
  if (user && !view.record?.outcomes) truncateFrom(user);
  send(text);
}
function revealVisual(reply) {
  followOutput = false;
  requestAnimationFrame(() => {
    const m = $("#messages");
    m.scrollTop +=
      reply.el.getBoundingClientRect().top - m.getBoundingClientRect().top - 10;
  });
}
function scroll() {
  if (scrollFrame) return;
  scrollFrame = requestAnimationFrame(() => {
    scrollFrame = null;
    $("#memory-count").textContent =
      String(Math.ceil(history.length / 2)).padStart(2, "0");
    $("#message-count").textContent =
      $("#messages").querySelectorAll(".message").length;
    if (followOutput) $("#messages").scrollTop = $("#messages").scrollHeight;
  });
}
function webSourceURL(value) {
  try {
    const u = new URL(value);
    return u.protocol === "https:" && !u.username && !u.password
      ? u.href
      : null;
  } catch {
    return null;
  }
}
function sourceURL(value, hosts) {
  try {
    const u = new URL(value);
    return u.protocol === "https:" &&
      hosts.includes(u.hostname) &&
      !u.username &&
      !u.password
      ? u.href
      : null;
  } catch {
    return null;
  }
}
function link(text, url) {
  const a = document.createElement("a");
  a.textContent = text;
  a.href = url;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  return a;
}
function renderReferences(references, reply) {
  const tray = document.createElement("div");
  tray.className = "reference-tray";
  let count = 0;
  for (const [index, reference] of references.slice(0, 5).entries()) {
    const url =
      reference.kind === "web"
        ? webSourceURL(reference.url)
        : sourceURL(reference.url, ["en.wikipedia.org"]);
    if (!url) continue;
    count++;
    const card = document.createElement("article");
    card.className = "reference-card";
    const image = reference.image,
      src = sourceURL(image?.url, [
        "upload.wikimedia.org",
        "thumb.wikimedia.org",
      ]),
      credit = sourceURL(image?.creditURL, ["commons.wikimedia.org"]);
    if (src && credit && image.license) {
      const img = document.createElement("img");
      img.src = src;
      img.alt = image.alt || reference.title;
      img.loading = "lazy";
      img.decoding = "async";
      img.referrerPolicy = "no-referrer";
      img.addEventListener("error", () => img.remove(), { once: true });
      card.append(img);
    }
    const copy = document.createElement("div");
    copy.className = "reference-copy";
    const label = document.createElement("div");
    label.className = "source-label";
    label.textContent =
      reference.kind === "web"
        ? `[${index + 1}] ${new URL(url).hostname.replace(/^www\./, "")} · ${reference.read ? "PAGE READ" : "SEARCH RESULT"}`
        : `[${index + 1}] WIKIPEDIA`;
    const title = document.createElement("h3");
    title.textContent = reference.title;
    const extract = document.createElement("p");
    extract.textContent =
      reference.extract.slice(0, 220) +
      (reference.extract.length > 220 ? "…" : "");
    copy.append(label, title, extract, link("Read source ↗", url));
    card.append(copy);
    if (src && credit && image.license) {
      const attribution = document.createElement("div");
      attribution.className = "image-credit";
      const artist = document.createElement("span");
      artist.textContent = image.artist;
      attribution.append(artist, link(`Image · ${image.license} ↗`, credit));
      card.append(attribution);
    }
    tray.append(card);
  }
  if (count) {
    const details = document.createElement("details");
    details.className = "source-details";
    const summary = document.createElement("summary");
    summary.textContent = `Sources · ${count}`;
    details.append(summary, tray);
    reply.el.append(details);
  }
  scroll();
}

function renderImages(images, reply) {
  const gallery = document.createElement("div");
  gallery.className = "image-gallery";
  reply.hasGallery = true;
  let loaded = 0,
    settled = 0;
  const update = () => {
    reply.content.textContent = loaded
      ? `${loaded} image${loaded === 1 ? "" : "s"} loaded. Select one to enlarge.`
      : settled >= gallery.children.length
        ? "The image previews could not load. Try another search."
        : "Loading image previews…";
  };
  for (const image of images.slice(0, 6)) {
    const src = sourceURL(image.url, [
        "upload.wikimedia.org",
        "thumb.wikimedia.org",
      ]),
      credit = sourceURL(image.creditURL, ["commons.wikimedia.org"]);
    if (!src || !credit) continue;
    const figure = document.createElement("figure");
    figure.className = "web-image";
    const button = document.createElement("button");
    button.type = "button";
    button.setAttribute("aria-label", "Enlarge " + image.alt);
    const img = document.createElement("img");
    img.src = src;
    img.alt = image.alt;
    img.loading = "lazy";
    img.referrerPolicy = "no-referrer";
    img.addEventListener(
      "load",
      () => {
        loaded++;
        settled++;
        update();
      },
      { once: true },
    );
    img.addEventListener(
      "error",
      () => {
        settled++;
        button.disabled = true;
        button.textContent = "Image unavailable";
        button.classList.add("image-error");
        update();
      },
      { once: true },
    );
    button.append(img);
    button.addEventListener("click", () => {
      $("#image-full").src = src;
      $("#image-full").alt = image.alt;
      $("#image-caption").textContent =
        image.alt + " · " + image.artist + " · " + image.license;
      $("#image-source").href = credit;
      $("#image-viewer").showModal();
    });
    const caption = document.createElement("figcaption"),
      title = document.createElement("strong");
    title.textContent = image.alt;
    caption.append(title, link(image.license + " · Source ↗", credit));
    figure.append(button, caption);
    gallery.append(figure);
  }
  reply.el.insertBefore(gallery, reply.content);
  reply.content.textContent = gallery.children.length
    ? "Loading image previews…"
    : "No image previews were found. Try a more specific topic.";
  scroll();
}
async function discoverTopic(topic, original) {
  if (busy || recording || recordStarting) return;
  stopSpeech();
  busy = true;
  controller = new AbortController();
  updateControls();
  document.body.dataset.view = "chat";
  $("#view-toggle").setAttribute("aria-pressed", "false");
  const requestText = original || `Show me images of ${topic}`;
  message("user", requestText);
  const reply = message("assistant", "Searching for images…");
  reply.content.classList.add("lookup-loader");
  state("thinking");
  notice();
  try {
    const r = await apiFetch("/api/images", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query: topic }),
      signal: controller.signal,
    });
    const data = await r.json();
    if (!r.ok) throw new Error(data.error);
    reply.content.classList.remove("lookup-loader");
    reply.content.textContent = data.images.length
      ? `Here’s what I found for “${data.query}”. Click an image for a closer look.`
      : "No images found. Try a simpler or more specific topic.";
    renderImages(data.images, reply);
    revealVisual(reply);
    reply.record.text = `Image gallery: ${data.query}`;
    reply.record.events.push({
      type: "images",
      images: data.images,
      query: data.query,
    });
    history.push(
      { role: "user", content: requestText },
      {
        role: "assistant",
        content: `Displayed ${data.images.length} images of ${data.query} in an inline gallery.`,
      },
    );
    saveConversation();
    log(`Image search: ${data.query}`);
  } catch (e) {
    reply.content.classList.remove("lookup-loader");
    reply.content.textContent =
      e.name === "AbortError"
        ? "Search stopped."
        : `Image search unavailable: ${e.message}`;
    if (e.name !== "AbortError") {
      const search = new URL("https://commons.wikimedia.org/w/index.php");
      search.search = new URLSearchParams({
        search: topic,
        title: "Special:MediaSearch",
        type: "image",
      });
      reply.el.append(link("Search Wikimedia Commons ↗", search.href));
    }
    if (liveMode) endLive();
  } finally {
    busy = false;
    controller = null;
    updateControls();
    rest();
    scroll();
    if (liveMode) queueListen();
  }
}
$("#image-search").addEventListener("click", () => {
  if (liveMode) endLive();
  $("#image-query").value = $("#prompt").value.trim().slice(0, 160);
  $("#image-search-dialog").showModal();
  $("#image-query").focus();
});
$("#image-search-close").addEventListener("click", () =>
  $("#image-search-dialog").close(),
);
$("#image-search-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const q = $("#image-query").value.trim();
  if (!q) return;
  $("#image-search-dialog").close();
  discoverTopic(q);
});
$("#image-close").addEventListener("click", () => $("#image-viewer").close());
$("#prompt").addEventListener("input", updateControls);
function queueListen() {
  clearTimeout(liveTimer);
  if (liveMode)
    liveTimer = setTimeout(() => {
      if (
        liveMode &&
        !busy &&
        !recording &&
        !recordStarting &&
        !speechController
      )
        $("#mic").click();
    }, 600);
}
function endLive() {
  liveMode = false;
  $("#live-end").hidden = true;
  clearTimeout(liveTimer);
  $("#live").setAttribute("aria-pressed", "false");
  $("#live").lastChild.textContent = " Start live voice";
  $("#auto-speak").disabled = !status.tts;
  if (recording) {
    recording.discard = true;
    finishRecording();
  }
  stopSpeech();
  if (!busy) rest();
}
$("#live-end").addEventListener("click", () => {
  endLive();
  notice("Live voice stopped.");
});
$("#live").addEventListener("click", () => {
  if (liveMode) {
    endLive();
    notice("Live voice stopped.");
    return;
  }
  if (busy || recording || recordStarting) return;
  if (!status.connected || !status.stt || !status.tts) {
    notice(
      "Live voice needs a connected model, local microphone recognition, and a local voice. Check Connections & voice.",
    );
    $("#settings").showModal();
    return;
  }
  liveMode = true;
  liveMisses = 0;
  $("#live-end").hidden = false;
  $("#live").setAttribute("aria-pressed", "true");
  $("#live").lastChild.textContent = " End live voice";
  $("#auto-speak").checked = true;
  $("#auto-speak").disabled = true;
  notice(
    "Live voice is on. Speak, then pause to send. Use End live voice or Escape to stop.",
  );
  queueListen();
});
function disposePanels() {
  for (const el of $("#messages").querySelectorAll(".map-card,.planner-card"))
    el.dispatchEvent(new Event("jarvis-dispose"));
}
function stopSpeech() {
  $("#test-voice").textContent = "Preview assistant voice ▷";
  $("#voice-stop").hidden = true;
  speechEpoch++;
  speechController?.abort();
  speechController = null;
  if (audio) {
    audio.pause();
    audio = null;
  }
  if (audioURL) {
    URL.revokeObjectURL(audioURL);
    audioURL = null;
  }
}
function playBlob(blob) {
  return new Promise((resolve, reject) => {
    if (audioURL) URL.revokeObjectURL(audioURL);
    audioURL = URL.createObjectURL(blob);
    audio = new Audio(audioURL);
    audio.volume = voiceVolume();
    audio.onended = resolve;
    audio.onerror = () => reject(new Error("This computer couldn’t play the assistant’s voice."));
    audio.play().catch(reject);
  });
}
// Speaks a reply sentence by sentence: the first piece plays while the next
// one is synthesised, so long replies start talking almost immediately.
async function speak(text) {
  stopSpeech();
  const chunks = speechChunks(text).slice(0, 60);
  if (!chunks.length) return;
  const epoch = speechEpoch;
  speechController = new AbortController();
  const { signal } = speechController;
  $("#test-voice").textContent = "Stop voice ■";
  state("speaking");
  log("Synthesising local speech");
  const synth = (piece) => {
    const p = apiFetch("/api/speak", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: piece }),
      signal,
    }).then(async (response) => {
      if (!response.ok) throw new Error((await response.json()).error);
      return response.blob();
    });
    p.catch(() => {}); // awaited below; avoid an unhandled rejection if stopped first
    return p;
  };
  try {
    let next = synth(chunks[0]);
    for (let i = 0; i < chunks.length; i++) {
      const blob = await next;
      if (epoch !== speechEpoch) return;
      next = i + 1 < chunks.length ? synth(chunks[i + 1]) : null;
      if (i === 0) log("Playing assistant voice");
      await playBlob(blob);
      if (epoch !== speechEpoch) return;
    }
    stopSpeech();
    rest();
    queueListen();
  } catch (e) {
    if (epoch !== speechEpoch) return;
    if (liveMode) endLive();
    stopSpeech();
    if (e.name === "NotAllowedError") {
      notice("Click a reply’s “Listen” button to allow audio playback.");
      rest();
    } else voiceError("Voice: " + e.message);
  }
}
async function send(override) {
  const typed = override === undefined;
  const text = (typed ? $("#prompt").value : override).trim();
  if (!text || busy || recording || authWorking || status.auth?.pending) return;
  if (!status.connected) {
    notice("Connect an AI model in Settings before sending. Your message is still in the box.");
    return;
  }
  conversationId = conversationId || crypto.randomUUID();
  stopSpeech();
  notice();
  busy = true;
  updateControls();
  if (typed) {
    $("#prompt").value = "";
    store.set(draftKey(), null);
  }
  history.push({ role: "user", content: text });
  message("user", text);
  const reply = message("assistant", "");
  reply.el.classList.add("pending");
  followOutput = true;
  controller = new AbortController();
  let output = "",
    complete = false,
    toolContext = "",
    streamError = null;
  state("thinking");
  log(`Prompt sent to ${$("#model").value}`);
  // Only the tail is sent; the server selects what fits the model's budget.
  let sent = history.slice(-MAX_SENT_MESSAGES);
  while (sent.length > 1 && sent[0].role !== "user") sent = sent.slice(1);
  try {
    const response = await apiFetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        messages: sent,
        conversationId,
        expectedAccount: activeAccount || undefined,
        model: $("#model").value,
        visualContext,
        webSearch: visualContext,
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        liveUI: floatingUI.context(),
      }),
      signal: controller.signal,
    });
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      throw Object.assign(new Error(data.error || `Request failed (${response.status})`), {
        code: data.code,
        status: response.status,
      });
    }
    const reader = response.body.getReader(),
      decoder = new TextDecoder();
    let pending = "";
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      pending += decoder.decode(value, { stream: true });
      let i;
      while ((i = pending.indexOf("\n")) >= 0) {
        const line = pending.slice(0, i);
        pending = pending.slice(i + 1);
        if (!line.trim()) continue;
        let event;
        try {
          event = JSON.parse(line);
        } catch {
          continue;
        }
        if (event.type === "run") {
          reply.record.runId = event.id;
          log("Request " + event.id.slice(0, 8) + " started");
        }
        if (event.type === "error") {
          streamError = Object.assign(new Error(event.error), {
            code: event.code,
            status: event.status,
            requestId: event.requestId,
          });
          throw streamError;
        }
        if (
          [
            "images",
            "map",
            "planner",
            "weather",
            "information",
            "references",
            "result",
            "tool",
            "ui",
            "ui_control",
            "ui_popout",
          ].includes(event.type)
        )
          applyPanelEvent(event, reply);
        if (event.type === "workspace_changed")
          workspaceUI.refresh().catch(() => {});
        if (event.type === "activity") {
          log(event.text);
          $("#state-detail").textContent = event.text;
        }
        if (event.type === "warning") {
          notice(event.text);
          log(event.text);
        }
        if (event.type === "token") {
          output += event.content;
          reply.el.classList.remove("pending");
          if (!reply.frame)
            reply.frame = requestAnimationFrame(() => {
              reply.frame = null;
              if (!reply.hasGallery)
                renderMessage(reply.content, output, { final: false });
              scroll();
            });
        }
        if (event.type === "done") {
          complete = true;
          toolContext = event.context || "";
        }
      }
    }
    if (!complete)
      throw Object.assign(new Error("Response was interrupted."), { code: "interrupted" });
    if (!output.trim())
      throw Object.assign(new Error("The model returned no text."), { code: "empty_reply" });
    if (reply.frame) cancelAnimationFrame(reply.frame);
    reply.frame = null;
    reply.el.classList.remove("pending");
    if (!reply.hasGallery) renderMessage(reply.content, output);
    reply.record.text = output;
    history.push({
      role: "assistant",
      content:
        output +
        (toolContext ? "\n\n[Tool outcomes: " + toolContext.slice(0, 4000) + "]" : ""),
    });
    addReplyActions(reply, output);
    saveConversation();
    log("Response complete");
  } catch (e) {
    if (reply.frame) cancelAnimationFrame(reply.frame);
    reply.frame = null;
    reply.el.classList.remove("pending");
    complete = false;
    const stopped = e.name === "AbortError";
    if (output) renderMessage(reply.content, output);
    else reply.content.textContent = "";
    const outcomes = (reply.record.events || [])
      .filter((e) => e.type === "tool" && e.status !== "running")
      .map(
        (e) =>
          e.name +
          ": " +
          (e.status === "complete" ? e.outcome || "confirmed" : "failed"),
      )
      .join("; ");
    const info = explainError(e);
    reply.record.text = output;
    reply.record.failed = { title: info.title, text: info.text, code: e.code || (stopped ? "stopped" : ""), status: e.status || 0 };
    if (outcomes) reply.record.outcomes = outcomes;
    // A partial answer or completed tool work is real context; a bare failure is
    // not, so it stays out of the model history and Retry replaces it cleanly.
    if (output || outcomes)
      history.push({
        role: "assistant",
        content:
          (output || "(reply failed)") +
          (outcomes ? "\n[Tool outcomes before interruption: " + outcomes.slice(0, 4000) + "]" : ""),
      });
    showFailure(reply, e, text);
    saveConversation();
    if (liveMode) endLive();
    log(stopped ? "Response stopped" : "Response failed");
    if (!stopped) notice(info.title + ". Use Retry below to try again.");
  } finally {
    busy = false;
    controller = null;
    updateControls();
    rest();
    $("#prompt").focus();
  }
  if (complete && output && $("#auto-speak").checked) await speak(output);
}
$("#chat-form").addEventListener("submit", (e) => {
  e.preventDefault();
  send();
});
$("#prompt").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    send();
  }
});
$("#stop").addEventListener("click", () => {
  if (liveMode) endLive();
  controller?.abort();
});
$("#refresh").addEventListener("click", () => refresh());
$("#clear").addEventListener("click", () => {
  try {
    localStorage.removeItem("jarvis.activeChat." + (activeAccount || "local"));
  } catch {}
  stopSpeech();
  history = [];
  transcript = [];
  conversationId = null;
  disposePanels();
  $("#messages").replaceChildren();
  views.length = 0;
  document.body.dataset.conversation = "false";
  $("#hero-welcome").replaceChildren(welcomeTemplate.cloneNode(true));
  $("#prompt").value = "";
  document.title = "JARVIS";
  restoreDraft();
  applyName();
  notice();
  rest();
  log("New conversation started");
  scroll();
});
document.addEventListener("click", (e) => {
  const panel = e.target.closest("[data-panel]");
  if (panel) {
    $("#prompt").value =
      panel.dataset.panel === "map"
        ? "Show me a map of Thailand"
        : "Show my calendar for the next 7 days";
    send();
    return;
  }
  const topic = e.target.closest("[data-images]");
  if (topic) {
    discoverTopic(topic.dataset.images);
    return;
  }
  const button = e.target.closest("[data-prompt]");
  if (button) {
    $("#prompt").value = button.dataset.prompt;
    $("#prompt").focus();
  }
});
$("#test-voice").addEventListener("click", () => {
  if (speechController) {
    stopSpeech();
    rest();
    return;
  }
  if (!busy && !recording)
    speak(
      `Hello${displayName() ? ", " + displayName() : ""}. Your assistant is ready. What shall we work on?`,
    );
});
$("#auto-speak").addEventListener("change", () => {
  if (!$("#auto-speak").checked) {
    stopSpeech();
    if (!busy && !recording) rest();
  }
});
// Capture PCM directly: no cloud speech recognition, codecs, or ffmpeg required.
function wav(samples, rate) {
  const length = Math.floor((samples.length * 16000) / rate);
  const buffer = new ArrayBuffer(44 + length * 2),
    v = new DataView(buffer);
  const str = (at, s) =>
    [...s].forEach((c, i) => v.setUint8(at + i, c.charCodeAt(0)));
  str(0, "RIFF");
  v.setUint32(4, 36 + length * 2, true);
  str(8, "WAVE");
  str(12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, 16000, true);
  v.setUint32(28, 32000, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  str(36, "data");
  v.setUint32(40, length * 2, true);
  for (let i = 0; i < length; i++) {
    const start = Math.floor((i * rate) / 16000),
      end = Math.max(start + 1, Math.floor(((i + 1) * rate) / 16000));
    let sum = 0;
    for (let j = start; j < Math.min(end, samples.length); j++)
      sum += samples[j];
    const x = Math.max(-1, Math.min(1, sum / (end - start)));
    v.setInt16(44 + i * 2, x < 0 ? x * 32768 : x * 32767, true);
  }
  return buffer;
}
async function finishRecording() {
  const r = recording;
  if (!r) return;
  recording = null;
  clearTimeout(r.timer);
  r.processor.disconnect();
  r.source.disconnect();
  r.mute.disconnect();
  r.stream.getTracks().forEach((t) => t.stop());
  await r.ctx.close();
  $("#mic").innerHTML = micIcon;
  $("#mic").setAttribute("aria-label", "Start recording");
  $("#mic").setAttribute("aria-pressed", "false");
  document.body.style.setProperty("--level", "0");
  if (r.discard) {
    updateControls();
    rest();
    return;
  }
  if (r.noSpeech) {
    // Nothing was said: never send noise or an empty fragment.
    updateControls();
    rest();
    if (liveMode && ++liveMisses >= 2) {
      endLive();
      notice("Live voice paused because I didn’t hear anything. Press Start live voice to continue.");
    } else queueListen();
    return;
  }
  liveMisses = 0;
  busy = true;
  controller = new AbortController();
  updateControls();
  state("transcribing");
  let failure = null;
  try {
    const samples = new Float32Array(
      r.chunks.reduce((n, c) => n + c.length, 0),
    );
    let offset = 0;
    for (const c of r.chunks) {
      samples.set(c, offset);
      offset += c.length;
    }
    if (samples.length < r.rate * 0.25)
      throw new Error("Recording was too short. Please try again.");
    const response = await apiFetch("/api/transcribe", {
      method: "POST",
      headers: { "Content-Type": "audio/wav" },
      body: wav(samples, r.rate),
      signal: controller.signal,
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error);
    $("#prompt").value = data.text;
    notice(
      data.text
        ? liveMode
          ? ""
          : "Transcript ready. Review it, then press Send."
        : "No speech detected. Please try again.",
    );
    log("Local transcription complete");
    $("#prompt").focus();
  } catch (e) {
    failure = e.name === "AbortError" ? null : `Speech recognition: ${e.message}`;
    if (!failure) notice("Transcription stopped.");
    if (liveMode) endLive();
    log("Transcription ended");
  } finally {
    controller = null;
    busy = false;
    updateControls();
    if (failure) voiceError(failure);
    else rest();
  }
  if (liveMode) {
    if ($("#prompt").value.trim()) await send();
    else queueListen();
  }
}
$("#mic").addEventListener("click", async () => {
  if (recording) return finishRecording();
  if (busy || recordStarting) return;
  if (!status.stt) {
    if (liveMode) endLive();
    notice(
      status.speech?.binary
        ? "Speech recognition needs a one-time model download. Opening Settings → Microphone."
        : "Speech recognition isn’t installed yet. Opening Settings → Microphone for the steps.",
    );
    $("#settings").showModal();
    $("#speech-card")?.scrollIntoView({ block: "center" });
    return;
  }
  stopSpeech();
  recordStarting = true;
  updateControls();
  let stream, ctx;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: micConstraints(),
    });
    ctx = new AudioContext();
    await ctx.resume();
    const source = ctx.createMediaStreamSource(stream),
      processor = ctx.createScriptProcessor(4096, 1, 1),
      mute = ctx.createGain();
    mute.gain.value = 0;
    const r = {
      stream,
      ctx,
      source,
      processor,
      mute,
      chunks: [],
      rate: ctx.sampleRate,
      vad: liveMode ? createVAD({ silenceMs: silenceMs() }) : null,
    };
    recording = r;
    processor.onaudioprocess = (e) => {
      if (recording !== r) return;
      const samples = new Float32Array(e.inputBuffer.getChannelData(0));
      r.chunks.push(samples);
      let power = 0;
      for (const s of samples) power += s * s;
      const level = Math.sqrt(power / samples.length);
      document.body.style.setProperty("--level", Math.min(1, level * 8));
      if (r.vad) {
        const result = r.vad.push(level, performance.now(), (samples.length / r.rate) * 1000);
        if (result === "no-speech") {
          r.noSpeech = true;
          finishRecording();
        } else if (result === "end") finishRecording();
      }
    };
    source.connect(processor);
    processor.connect(mute);
    mute.connect(ctx.destination);
    r.timer = setTimeout(finishRecording, 45000);
    $("#mic").textContent = "■";
    $("#mic").setAttribute("aria-label", "Finish recording");
    $("#mic").setAttribute("aria-pressed", "true");
    notice(
      liveMode
        ? "Listening locally · pause to send."
        : "Recording locally · maximum 45 seconds. Click ■ to finish.",
    );
    state("listening");
    log("Microphone opened · local capture");
  } catch (e) {
    stream?.getTracks().forEach((t) => t.stop());
    if (ctx) await ctx.close();
    if (liveMode) endLive();
    voiceError(micError(e));
  } finally {
    recordStarting = false;
    updateControls();
  }
});
const typing = (t) =>
  t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
window.addEventListener("keydown", (e) => {
  const mod = e.metaKey || e.ctrlKey;
  const dialogOpen = document.querySelector("dialog[open]");
  if (mod && e.shiftKey && e.key.toLowerCase() === "o" && !dialogOpen) {
    e.preventDefault();
    if (!$("#clear").disabled) $("#clear").click();
    return;
  }
  if (mod && e.key.toLowerCase() === "k") {
    e.preventDefault();
    workspaceUI.open("chats");
    return;
  }
  if (mod && e.key === ",") {
    e.preventDefault();
    $("#settings").showModal();
    return;
  }
  if (mod && e.shiftKey && e.key.toLowerCase() === "c" && !dialogOpen) {
    const last = [...transcript].reverse().find((t) => t.role === "assistant" && t.text && !t.failed);
    if (last) {
      e.preventDefault();
      copyText(last.text).then((ok) => notice(ok ? "Last reply copied." : "Copy failed."));
    }
    return;
  }
  if (e.key === "/" && !typing(e.target) && !dialogOpen) {
    e.preventDefault();
    $("#prompt").focus();
    return;
  }
  if (
    e.key === "ArrowUp" &&
    e.target === $("#prompt") &&
    !$("#prompt").value &&
    !busy
  ) {
    const last = [...views].reverse().find((v) => v.record?.role === "user");
    if (last) {
      e.preventDefault();
      editMessage(last);
    }
    return;
  }
  if (e.key === "Escape") {
    if (liveMode) endLive();
    controller?.abort();
    stopSpeech();
    if (!busy && !recording) rest();
  }
});
window.addEventListener("pagehide", () => {
  liveMode = false;
  clearTimeout(liveTimer);
  clearInterval(authPolling);
  stopSpeech();
  recording?.stream.getTracks().forEach((t) => t.stop());
  recording?.ctx.close();
  controller?.abort();
});
if (new URLSearchParams(location.search).has("signin")) {
  window.history.replaceState(null, "", "/");
}
$("#model").addEventListener("change", () => {
  store.set(modelKey(), $("#model").value);
  $("#model-short").textContent = $("#model").selectedOptions[0]?.textContent || "Connect a model";
});
let draftTimer = null;
$("#prompt").addEventListener("input", () => {
  clearTimeout(draftTimer);
  draftTimer = setTimeout(() => store.set(draftKey(), $("#prompt").value), 300);
});
function restoreDraft() {
  const draft = store.get(draftKey());
  if (draft && !$("#prompt").value) $("#prompt").value = draft;
  updateControls();
}
visualContext = store.get("internet") !== "off";
$("#visual-context").setAttribute("aria-pressed", String(visualContext));
// Jump-to-latest appears when the user scrolls up during a reply.
const jump = document.createElement("button");
jump.type = "button";
jump.className = "jump-latest";
jump.textContent = "↓ Latest";
jump.hidden = true;
jump.setAttribute("aria-label", "Scroll to the latest message");
jump.addEventListener("click", () => {
  followOutput = true;
  jump.hidden = true;
  $("#messages").scrollTo({ top: $("#messages").scrollHeight, behavior: "smooth" });
});
$(".compose-area").prepend(jump);
$("#messages").addEventListener("scroll", () => {
  const m = $("#messages");
  jump.hidden = m.scrollHeight - m.scrollTop - m.clientHeight < 140;
});
workspaceUI = initWorkspace({
  api: apiFetch,
  getAccount: () => activeAccount,
  onResume: restoreConversation,
  onRename: (id, title) => {
    if (id === conversationId) document.title = title + " · JARVIS";
  },
  onDelete: (id) => {
    if (id === conversationId) $("#clear").click();
  },
});
settingsUI = initSettings({
  api: apiFetch,
  refresh,
  speak,
  stopSpeech,
  workspaceUI,
  isHosted,
  getStatus: () => status,
  onPreferences: () => {
    applyName();
    settingsUI?.renderPreferences();
  },
  openSetup: () => setupUI.open(),
});
setupUI = initSetup({
  api: apiFetch,
  refresh,
  speak,
  workspaceUI,
  settingsUI,
  getStatus: () => status,
  onPreferences: () => applyName(),
});
log("Workspace initialised");
refresh().then(async () => {
  try {
    const ws = await workspaceUI.refresh();
    applyName();
    for (const n of ws.notices || [])
      if (n.type === "recovered") {
        notice(
          `Your saved workspace file was damaged, so JARVIS started a clean one. The damaged copy was kept as ${n.file}.`,
        );
        workspaceUI.action({ action: "dismissNotice", id: n.id }).catch(() => {});
      }
  } catch (e) {
    notice(e.message);
  }
  const params = new URLSearchParams(location.search),
    panel = params.get("panel");
  if (
    ["addons", "chats", "memory", "notes", "projects", "activity"].includes(
      params.get("workspace"),
    )
  )
    workspaceUI.open(params.get("workspace"));
  if (["map", "calendar", "images"].includes(panel)) {
    $("#prompt").value =
      panel === "images"
        ? `Show images of ${(params.get("topic") || "dogs").slice(0, 160)}`
        : panel === "map"
          ? "Show me a map of Thailand"
          : "Show my calendar for the next 7 days";
    window.history.replaceState(null, "", "/?v=agent");
    send();
    return;
  }
  try {
    const id = localStorage.getItem(
      "jarvis.activeChat." + (activeAccount || "local"),
    );
    if (id) {
      const chat = await workspaceUI.action({ action: "getChat", id });
      if (chat) restoreConversation(chat);
    }
  } catch (e) {
    notice("Your saved conversation could not be restored: " + e.message);
  }
  restoreDraft();
  if (!isHosted && status.version && !status.setupComplete) {
    await settingsUI.load().catch(() => {});
    setupUI.open();
  }
});

function applyPanelEvent(event, reply) {
  if (reply.record && !restoring) {
    const { arguments: toolArgs, ...saved } = event;
    reply.record.events.push(event.type === "tool" ? saved : event);
  }
  if (event.type === "tool") {
    if (!reply.tools) {
      reply.tools = document.createElement("div");
      reply.tools.className = "tool-trace";
      reply.toolLabels = {};
      reply.el.insertBefore(reply.tools, reply.content);
    }
    let label = reply.toolLabels[event.name];
    if (!label) {
      label = document.createElement("span");
      reply.tools.append(label);
      reply.toolLabels[event.name] = label;
    }
    label.dataset.status = event.status;
    label.textContent =
      (event.status === "running"
        ? "◌ "
        : event.status === "complete"
          ? event.outcome === "dispatched"
            ? "↗ "
            : event.outcome === "no_results"
              ? "∅ "
              : "✓ "
          : "! ") + event.name.replace(/_/g, " ");
    if (event.outcome)
      label.title =
        event.outcome === "dispatched"
          ? "Sent to the browser; rendering is not confirmed."
          : event.outcome === "no_results"
            ? "The lookup returned no results."
            : "Result confirmed by the tool.";
    if (event.error) label.title = event.error;
    return;
  }
  if (event.type === "ui") {
    try {
      if (!restoring) floatingUI.open(event.spec, event.issuedAt);
      const chip = document.createElement("button");
      chip.className = "live-panel-link";
      chip.textContent = "◴ " + event.spec.title + " ↗";
      chip.onclick = () => {
        try {
          floatingUI.reopen(event.spec);
        } catch (e) {
          floatingUI.notify(e.message);
        }
      };
      reply.el.insertBefore(chip, reply.content);
    } catch (e) {
      floatingUI.notify(e.message);
    }
    return;
  }
  if (event.type === "ui_control") {
    if (!restoring)
      try {
        floatingUI.control(event);
      } catch (e) {
        floatingUI.notify(e.message);
      }
    return;
  }
  if (event.type === "ui_popout") {
    if (!restoring)
      try {
        floatingUI.floatVisual(event.panel);
      } catch (e) {
        floatingUI.notify(e.message);
      }
    return;
  }
  if (event.type === "references") {
    renderReferences(event.references, reply);
    return;
  }
  document.body.dataset.view = "chat";
  $("#view-toggle").setAttribute("aria-pressed", "false");
  const before = new Set(reply.el.children);
  if (event.type === "images") renderImages(event.images, reply);
  if (event.type === "map") renderMap(event.map, reply);
  if (event.type === "planner")
    renderPlanner(event.planner, reply, activeAccount || "local");
  if (event.type === "weather") renderWeather(event.forecast, reply);
  if (event.type === "information") renderInformation(event.info, reply);
  if (event.type === "result") renderResult(event, reply);
  for (const node of reply.el.children)
    if (
      !before.has(node) &&
      node !== reply.content &&
      !node.classList.contains("tool-trace")
    )
      floatingUI.enhance(
        node,
        event.type,
        event.type === "weather"
          ? "Weather forecast"
          : event.type === "images"
            ? "Image gallery"
            : event.type === "planner"
              ? "Your planner"
              : event.type === "map"
                ? "Interactive map"
                : event.type === "information"
                  ? "Visual overview"
                  : "Result",
      );
  if (!restoring) revealVisual(reply);
}
async function saveConversation() {
  if (!history.length || restoring || !workspaceUI) return;
  conversationId = conversationId || crypto.randomUUID();
  const savedId = conversationId,
    savedAccount = activeAccount;
  const chat = {
    id: conversationId,
    title: autoTitle(transcript.find((t) => t.role === "user")?.text),
    history: history.slice(-1000),
    turns: transcript.slice(-1000),
  };
  try {
    await workspaceUI.action({ action: "saveChat", chat });
    if (conversationId === savedId && activeAccount === savedAccount)
      localStorage.setItem(
        "jarvis.activeChat." + (savedAccount || "local"),
        savedId,
      );
    $("#memory-status").title =
      "Conversation saved on this Mac. Click to manage personal memory.";
    workspaceUI.refresh().catch(() => {});
  } catch (e) {
    notice("Conversation not saved: " + e.message + " Keep this tab open.");
  }
}
async function restoreConversation(chat) {
  if (busy || recording) return;
  stopSpeech();
  disposePanels();
  $("#messages").replaceChildren();
  views.length = 0;
  history = chat.history;
  conversationId = chat.id;
  transcript = chat.turns;
  restoring = true;
  try {
    for (const turn of transcript) {
      const reply = message(turn.role, turn.text);
      reply.record = turn;
      if (turn.role === "assistant") {
        for (const event of turn.events || []) applyPanelEvent(event, reply);
        // Older saves stored the failure text as the reply itself.
        if (!reply.hasGallery && turn.text) renderMessage(reply.content, turn.text);
        if (turn.failed) {
          const user = previousUser(turn);
          showFailure(reply, { message: turn.failed.text, code: turn.failed.code, status: turn.failed.status }, user?.text || "", {
            canRetry: Boolean(user),
          });
        } else if (turn.text) addReplyActions(reply, turn.text);
      }
    }
  } finally {
    restoring = false;
    updateControls();
    rest();
  }
  try {
    localStorage.setItem(
      "jarvis.activeChat." + (activeAccount || "local"),
      conversationId,
    );
  } catch {}
  requestAnimationFrame(() => {
    $("#messages").scrollTop = $("#messages").scrollHeight;
  });
}
