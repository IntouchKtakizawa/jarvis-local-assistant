// Small, dependency-free helpers for the chat surface: code blocks, copying,
// automatic titles and human-readable error explanations.

const KEYWORDS = new Set(
  (
    "abstract and as async await break case catch class const continue def del " +
    "default do elif else enum except export extends false final finally fn for " +
    "from func function go if impl import in interface is lambda let loop match " +
    "mod module mut new nil none not null or package pass private protected pub " +
    "public raise return self static struct super switch this throw throws true " +
    "try type typeof undefined use var void when where while with yield True False None"
  ).split(" "),
);
const escape = (s) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

// Tokenises common C-like, Python, shell and JSON code. It only wraps text in
// spans with fixed class names, so output is safe to assign as HTML.
export function highlightCode(source, language = "") {
  const hashComments = /^(py|python|sh|bash|zsh|shell|rb|ruby|yaml|yml|toml|r|perl)$/i.test(
    language,
  );
  const pattern = new RegExp(
    [
      String.raw`(\/\*[\s\S]*?\*\/|\/\/[^\n]*${hashComments ? String.raw`|#[^\n]*` : ""})`,
      String.raw`("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|` + "`(?:\\\\.|[^`\\\\])*`)",
      String.raw`(\b\d+(?:\.\d+)?(?:e[+-]?\d+)?\b|\b0x[0-9a-f]+\b)`,
      String.raw`([A-Za-z_$][\w$]*)`,
    ].join("|"),
    "gi",
  );
  let out = "",
    last = 0;
  for (const m of source.matchAll(pattern)) {
    out += escape(source.slice(last, m.index));
    const [text, comment, string, number, word] = m;
    const cls = comment
      ? "tok-comment"
      : string
        ? "tok-string"
        : number
          ? "tok-number"
          : word && KEYWORDS.has(word)
            ? "tok-keyword"
            : word && source[m.index + word.length] === "("
              ? "tok-call"
              : "";
    out += cls ? `<span class="${cls}">${escape(text)}</span>` : escape(text);
    last = m.index + text.length;
  }
  return out + escape(source.slice(last));
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.append(area);
    area.select();
    const ok = document.execCommand("copy");
    area.remove();
    return ok;
  }
}

export function flash(button, text = "Copied") {
  const original = button.dataset.label || button.textContent;
  button.dataset.label = original;
  button.textContent = text;
  setTimeout(() => (button.textContent = original), 1400);
}

// Adds a language label, highlighting and a copy button to finished code blocks.
export function enhanceCodeBlocks(container) {
  for (const pre of container.querySelectorAll("pre")) {
    if (pre.parentElement?.classList.contains("code-block")) continue;
    const code = pre.querySelector("code") || pre;
    const language =
      [...code.classList]
        .find((c) => c.startsWith("language-"))
        ?.slice(9)
        .replace(/[^\w+#-]/g, "") || "";
    const source = code.textContent;
    code.innerHTML = highlightCode(source, language);
    const wrap = document.createElement("div");
    wrap.className = "code-block";
    const bar = document.createElement("div");
    bar.className = "code-bar";
    const label = document.createElement("span");
    label.textContent = language || "code";
    const copy = document.createElement("button");
    copy.type = "button";
    copy.className = "code-copy";
    copy.textContent = "Copy code";
    copy.setAttribute("aria-label", `Copy ${language || "code"} block`);
    copy.addEventListener("click", async () =>
      flash(copy, (await copyText(source)) ? "Copied" : "Copy failed"),
    );
    bar.append(label, copy);
    pre.replaceWith(wrap);
    wrap.append(bar, pre);
  }
}

// A short local title from the first request. No model call, no cost.
export function autoTitle(text) {
  let t = String(text || "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  t = t.replace(
    /^(hey|hi|hello|ok|okay|please|so)[,!.\s]+/i,
    "",
  );
  t = t.replace(
    /^(jarvis[,\s]+)?(can|could|would|will) you (please )?|^(please |i want you to |i'd like you to |help me )/i,
    "",
  );
  t = t.split(/(?<=[.?!])\s/)[0].replace(/[.?!]+$/, "");
  if (!t) return "New conversation";
  if (t.length > 52) t = t.slice(0, 52).replace(/\s+\S*$/, "") + "…";
  return t.charAt(0).toUpperCase() + t.slice(1);
}

// Maps failures to: a plain explanation, a recovery action and technical detail.
// `action` ids are handled by the caller: retry, signin, settings, diagnostics,
// reconnect, newchat, models.
export function explainError(error = {}) {
  const code = error.code || "";
  const status = error.status || 0;
  const raw = error.message || String(error);
  const detail = [code && `code ${code}`, status && `HTTP ${status}`, error.requestId && `request ${error.requestId}`, raw]
    .filter(Boolean)
    .join(" · ");
  const make = (title, text, action, label) => ({ title, text, action, label, detail });
  if (error.name === "AbortError" || code === "stopped")
    return make("Reply stopped", "You stopped this reply. Retry when you’re ready.", "retry", "Retry");
  if (error.name === "TypeError" || code === "network" || /Failed to fetch|NetworkError|Load failed/i.test(raw))
    return make(
      "JARVIS couldn’t reach its local service",
      "The JARVIS service on this computer isn’t responding. If you closed the JARVIS window, start it again, then reconnect.",
      "reconnect",
      "Reconnect",
    );
  if (code === "interrupted")
    return make(
      "The reply was cut off",
      "The connection ended before the reply finished. Your message is saved — retry to get a full answer.",
      "retry",
      "Retry",
    );
  if (code === "empty_reply")
    return make("No answer came back", "The model returned an empty reply. Retry, or choose another model.", "retry", "Retry");
  if (/usage_limit|rate_limit|insufficient_quota/.test(code) || status === 429)
    return make(
      "Usage limit reached",
      "Your AI provider’s usage limit was reached. Wait a while, or switch to another model or provider in Settings.",
      "models",
      "Choose another model",
    );
  if (
    status === 401 ||
    /authentication_required|invalid_grant|invalid_token|invalid_user|plan_permission_required/.test(code) ||
    /sign in again|session expired/i.test(raw)
  )
    return make(
      "Please sign in again",
      "Your ChatGPT sign-in expired or was revoked. Sign in again — your conversations are kept.",
      "signin",
      "Sign in again",
    );
  if (/unsupported_capability|model_not_found|model_required/.test(code) || /model.*(unavailable|not found)/i.test(raw))
    return make(
      "That model isn’t available",
      "The selected model can’t be used right now. Pick another model in Settings.",
      "models",
      "Choose another model",
    );
  if (/ollama/i.test(raw) && /offline|ECONNREFUSED|fetch failed|unavailable/i.test(raw))
    return make(
      "The local model isn’t running",
      "JARVIS can’t reach Ollama on this computer. Open the Ollama app, then reconnect.",
      "reconnect",
      "Reconnect",
    );
  if (code === "timeout" || /timed? ?out|TimeoutError/i.test(raw) || status === 504)
    return make("That took too long", "The AI provider didn’t answer in time. Retry — shorter requests are faster.", "retry", "Retry");
  if (code === "message_too_long")
    return make("Message too long", raw, "", "");
  if (code === "invalid_conversation")
    return make("This conversation can’t continue", "Start a new conversation. The old one stays saved.", "newchat", "New conversation");
  if (status === 403)
    return make(
      "Access was refused",
      "Your AI provider refused this request for this account, workspace or region. Check your plan, or choose another model or provider.",
      "settings",
      "Open Settings",
    );
  if (status >= 500)
    return make("The AI service had a problem", "This is usually temporary. Retry in a moment.", "retry", "Retry");
  return make("Something went wrong", raw.slice(0, 300), "retry", "Retry");
}
