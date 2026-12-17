import { safeError } from "./privacy.js";
import { BrowserBridge } from "./browser-bridge.js";
import { Workspace } from "./workspace.js";
import { runAgent } from "./agent.js";
import { MapProvider } from "./panels.js";
import { WeatherProvider } from "./weather.js";
import { WebProvider } from "./web.js";
import { ReferenceProvider } from "./references.js";
import http from "node:http";
import { readFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { join, resolve } from "node:path";
import { OllamaProvider } from "./ollama.js";
import { ChatGPTAuth, AuthError } from "./auth.js";
import { lockRuntime } from "./runtime-lock.js";
import { ChatGPTProvider } from "./chatgpt.js";
import { speak, speakable, listVoices, transcribe, ttsProvider, voiceStatus } from "./voice.js";
import { AppSettings } from "./settings.js";
import { SpeechService } from "./speech.js";
import { runDiagnostics, sanitizedReport, ollamaInstalled, ollamaRunning } from "./diagnostics.js";
import { describeModels } from "./models.js";
const port = Number(process.env.PORT || 3210),
  origin = `http://127.0.0.1:${port}`;
const MAX_REQUEST_MESSAGES = 400;
const version = JSON.parse(
  await readFile(new URL("../package.json", import.meta.url), "utf8"),
).version;
if (process.env.AI_PROVIDER && !["chatgpt", "ollama"].includes(process.env.AI_PROVIDER))
  throw new Error("AI_PROVIDER must be chatgpt or ollama");
function localURL(value) {
  const u = new URL(value);
  if (
    u.protocol !== "http:" ||
    !["localhost", "127.0.0.1", "[::1]"].includes(u.hostname)
  )
    throw new Error("Voice and Ollama URLs must be local HTTP addresses");
  return u.origin;
}
// All private data lives under one folder (default: .local beside the app).
const dataDir = process.env.JARVIS_DATA_DIR
  ? resolve(process.env.JARVIS_DATA_DIR)
  : fileURLToPath(new URL("../.local/", import.meta.url));
const authDir = join(dataDir, "auth") + "/";
await lockRuntime(authDir);
const auth = new ChatGPTAuth({ dir: authDir, origin });
await auth.ready;
// Provider choice lives in settings.json (set in the app); AI_PROVIDER is the
// default for a first run. Switching takes effect without a restart.
const settings = new AppSettings(join(dataDir, "settings.json"));
await settings.load();
const chatgptProvider = new ChatGPTProvider(auth);
let ollamaProvider = null;
function providerName() {
  return settings.get().provider;
}
function provider() {
  if (providerName() === "chatgpt") return chatgptProvider;
  const s = settings.get();
  const key = [s.ollamaUrl, s.ollamaModel, s.ollamaTemperature, s.ollamaContext].join("|");
  if (!ollamaProvider || ollamaProvider.key !== key) {
    ollamaProvider = new OllamaProvider(localURL(s.ollamaUrl), s.ollamaModel || "qwen2.5:3b", {
      temperature: s.ollamaTemperature,
      contextLength: s.ollamaContext,
    });
    ollamaProvider.key = key;
  }
  return ollamaProvider;
}
// Model catalogues change rarely; avoid a network round trip on every status call.
let modelCache = null;
async function availableModels({ fresh = false } = {}) {
  const name = providerName();
  const a = await auth.status();
  const key = [name, a.activeId, settings.get().ollamaUrl].join("|");
  if (!fresh && modelCache?.key === key && Date.now() - modelCache.at < 60000)
    return modelCache.models;
  let models = [];
  if (name === "ollama") models = await provider().models({ detailed: true });
  else if (a.signedIn && a.planEnabled) models = await provider().models();
  models = describeModels(name, models);
  modelCache = { key, at: Date.now(), models };
  return models;
}
const referenceProvider = new ReferenceProvider();
const webProvider = new WebProvider();
const weatherProvider = new WeatherProvider();
const mapProvider = new MapProvider();
const bridge = new BrowserBridge(
  join(dataDir, "bridge") + "/",
  {
    origins: (
      process.env.JARVIS_WEB_ORIGINS || "https://intouchktakizawa.github.io"
    )
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
  },
);
const workspace = new Workspace(
  join(dataDir, "workspace") + "/",
);
async function workspaceAccount() {
  return providerName() === "ollama"
    ? "ollama-local"
    : (await auth.status()).activeId || "guest";
}
const whisper = localURL(process.env.WHISPER_URL || "http://127.0.0.1:8080");
const speech = new SpeechService({
  url: whisper,
  modelsDir: fileURLToPath(new URL("../models/", import.meta.url)),
  settings,
});
const files = {
  "/floating-ui.js": ["floating-ui.js", "text/javascript"],
  "/ui-spec.js": ["ui-spec.js", "text/javascript"],
  "/ui-math.js": ["ui-math.js", "text/javascript"],
  "/": ["index.html", "text/html"],
  "/app.js": ["app.js", "text/javascript"],
  "/styles.css": ["styles.css", "text/css"],
  "/doge.png": ["doge.png", "image/png"],
  "/doge.jpg": ["doge.jpg", "image/jpeg"],
  "/weather-ui.js": ["weather-ui.js", "text/javascript"],
  "/information-ui.js": ["information-ui.js", "text/javascript"],
  "/map-ui.js": ["map-ui.js", "text/javascript"],
  "/planner-ui.js": ["planner-ui.js", "text/javascript"],
  "/message-ui.js": ["message-ui.js", "text/javascript"],
  "/intents.js": ["intents.js", "text/javascript"],
  "/futuristic.css": ["futuristic.css", "text/css"],
  "/workspace-ui.js": ["workspace-ui.js", "text/javascript"],
  "/connection.js": ["connection.js", "text/javascript"],
  "/chat-tools.js": ["chat-tools.js", "text/javascript"],
  "/settings-ui.js": ["settings-ui.js", "text/javascript"],
  "/setup-ui.js": ["setup-ui.js", "text/javascript"],
  "/voice-core.js": ["voice-core.js", "text/javascript"],
};
const vendors = {
  "/vendor/leaflet.js": ["leaflet/dist/leaflet.js", "text/javascript"],
  "/vendor/leaflet.css": ["leaflet/dist/leaflet.css", "text/css"],
  "/vendor/marked.js": ["marked/lib/marked.esm.js", "text/javascript"],
  "/vendor/purify.js": ["dompurify/dist/purify.es.mjs", "text/javascript"],
};
const json = (res, status, data) => {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(data));
};
async function body(req, limit = 256000) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit)
      throw new AuthError("Request too large", "request_too_large", 413);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
let accountMutation = false;
const activeChats = new Set();
async function mutate(fn) {
  if (accountMutation || activeChats.size)
    throw new AuthError(
      "Stop the current reply or account operation first.",
      "operation_in_progress",
      409,
    );
  accountMutation = true;
  try {
    return await fn();
  } finally {
    accountMutation = false;
  }
}
function cookie(req, name) {
  return req.headers.cookie
    ?.split(";")
    .map((s) => s.trim())
    .find((s) => s.startsWith(name + "="))
    ?.slice(name.length + 1);
}
async function diagnostics() {
  return runDiagnostics({
    version,
    dataDir,
    settings,
    auth,
    speech,
    tts: voiceStatus,
    providerStatus: async () => {
      try {
        return { models: await availableModels({ fresh: true }) };
      } catch (e) {
        return { error: safeError(e) };
      }
    },
  });
}
export const server = http.createServer(async (req, res) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; media-src 'self' blob:; img-src 'self' data: https://upload.wikimedia.org https://thumb.wikimedia.org https://commons.wikimedia.org https://tile.openstreetmap.org; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  );
  const host = req.headers.host;
  if (![`127.0.0.1:${port}`, `localhost:${port}`].includes(host))
    return json(res, 403, { error: "Invalid host" });
  const url = new URL(req.url, origin),
    path = url.pathname;
  if (req.method === "GET" && host === `localhost:${port}`) {
    res.writeHead(302, { Location: origin + url.pathname + url.search });
    return res.end();
  }
  const requestOrigin = req.headers.origin,
    remote = Boolean(requestOrigin && requestOrigin !== origin);
  if (remote) {
    if (!bridge.origins.has(requestOrigin))
      return json(res, 403, {
        error: "This website is not allowed to access Jarvis.",
      });
    res.setHeader("Access-Control-Allow-Origin", requestOrigin);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader(
      "Access-Control-Allow-Headers",
      "Content-Type, X-Jarvis-Client, X-Jarvis-Pair",
    );
    res.setHeader("Access-Control-Allow-Private-Network", "true");
    if (req.method === "OPTIONS") {
      res.writeHead(204);
      return res.end();
    }
    if (
      path.startsWith("/api/auth/") ||
      path.startsWith("/api/settings") ||
      path.startsWith("/api/speech/") ||
      path.startsWith("/api/diagnostics") ||
      path === "/api/export" ||
      path === "/api/workspace/copy" ||
      path === "/api/workspace/sources" ||
      path === "/api/bridge/code" ||
      path === "/api/bridge/devices" ||
      path === "/api/bridge/revoke"
    )
      return json(res, 403, {
        error: "Manage sign-in and paired browsers in the local Jarvis app.",
      });
    if (
      path !== "/api/bridge/pair" &&
      !(await bridge.authorized(
        req.headers["x-jarvis-pair"],
        requestOrigin,
        await workspaceAccount(),
      ))
    )
      return json(res, 401, {
        error: "Pair this browser with the local Jarvis app first.",
      });
  }
  if (req.method === "POST" && req.headers["x-jarvis-client"] !== "1")
    return json(res, 403, {
      error: "Only the JARVIS app can access this endpoint",
    });
  const controller = new AbortController();
  res.on("close", () => controller.abort());
  try {
    if (req.method === "POST" && path === "/api/bridge/code")
      return json(res, 200, bridge.code(await workspaceAccount()));
    if (req.method === "GET" && path === "/api/bridge/devices")
      return json(res, 200, {
        devices: await bridge.list(await workspaceAccount()),
      });
    if (req.method === "POST" && path === "/api/bridge/revoke") {
      const { id } = JSON.parse(await body(req));
      await bridge.revoke(id, await workspaceAccount());
      return json(res, 200, { ok: true });
    }
    if (req.method === "POST" && path === "/api/bridge/pair") {
      if (!remote)
        return json(res, 400, { error: "Pair from the GitHub Pages website." });
      const data = JSON.parse(await body(req, 2000));
      return json(
        res,
        200,
        await bridge.pair({
          ...data,
          origin: requestOrigin,
          account: await workspaceAccount(),
        }),
      );
    }
    if (req.method === "GET" && vendors[path]) {
      const [name, type] = vendors[path];
      res.writeHead(200, { "Content-Type": type });
      return res.end(
        await readFile(
          fileURLToPath(new URL(`../node_modules/${name}`, import.meta.url)),
        ),
      );
    }
    if (req.method === "GET" && files[path]) {
      const [name, type] = files[path];
      res.writeHead(200, { "Content-Type": type });
      return res.end(
        await readFile(
          fileURLToPath(new URL(`../public/${name}`, import.meta.url)),
        ),
      );
    }
    if (req.method === "GET" && path === "/auth/callback") {
      try {
        await mutate(() =>
          auth.callback(url.searchParams, cookie(req, "jarvis_oauth")),
        );
        res.setHeader(
          "Set-Cookie",
          "jarvis_oauth=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0",
        );
        res.writeHead(303, { Location: "/?signin=complete" });
      } catch (e) {
        res.writeHead(303, { Location: "/?signin=failed" });
      }
      return res.end();
    }
    if (req.method === "POST" && path === "/api/auth/start") {
      const { accountId } = JSON.parse(await body(req));
      const binding = randomBytes(32).toString("base64url");
      const authUrl = await mutate(() => auth.start(accountId, binding));
      res.setHeader(
        "Set-Cookie",
        `jarvis_oauth=${binding}; HttpOnly; SameSite=Lax; Path=/; Max-Age=600`,
      );
      return json(res, 200, { authUrl });
    }
    if (req.method === "POST" && path === "/api/auth/resume") {
      const authUrl = await auth.resume(cookie(req, "jarvis_oauth"));
      return json(res, 200, { authUrl });
    }
    if (req.method === "POST" && path === "/api/auth/cancel") {
      await mutate(() => auth.cancel());
      return json(res, 200, { ok: true });
    }
    if (req.method === "POST" && path === "/api/auth/select") {
      const { id } = JSON.parse(await body(req));
      await mutate(() => auth.select(id));
      return json(res, 200, { ok: true });
    }
    if (req.method === "POST" && path === "/api/auth/logout") {
      const result = await mutate(() => auth.logout());
      return json(res, 200, result);
    }
    if (req.method === "POST" && path === "/api/auth/welcome") {
      await auth.welcome();
      return json(res, 200, { ok: true });
    }
    if (req.method === "GET" && path === "/api/status") {
      const authState = await auth.status();
      const name = providerName();
      let models = [],
        error = null;
      try {
        models = await availableModels({ fresh: url.searchParams.has("fresh") });
      } catch (e) {
        error = {
          message:
            name === "ollama"
              ? "JARVIS can’t reach Ollama on this computer. Open the Ollama app, then press Reconnect."
              : safeError(e),
          code: e.code || (name === "ollama" ? "ollama_offline" : undefined),
          status: e.status,
          requestId: e.requestId,
        };
      }
      const speechState = await speech.status();
      const s = settings.get();
      return json(res, 200, {
        version,
        provider: name,
        connected: models.length > 0,
        auth: authState,
        models,
        defaultModel:
          models.find((m) => m.recommended)?.id ||
          (name === "ollama" ? s.ollamaModel || models[0]?.id : "gpt-6-luna"),
        error,
        stt: speechState.ready,
        speech: {
          running: speechState.running,
          binary: speechState.binary,
          model: speechState.selected,
          error: speechState.error,
        },
        tts: await voiceStatus(),
        ttsProvider,
        setupComplete: s.setupComplete,
        voice: { name: s.ttsVoice, rate: s.ttsRate },
      });
    }
    if (req.method === "GET" && path === "/api/settings") {
      const s = settings.get();
      const [voices, speechState, installed, running] = await Promise.all([
        listVoices(),
        speech.status(),
        ollamaInstalled(),
        ollamaRunning(s.ollamaUrl),
      ]);
      return json(res, 200, {
        settings: s,
        voices,
        speech: speechState,
        ollama: { installed, running, url: s.ollamaUrl },
        dataDir: dataDir.replace(homedir(), "~"),
        version,
        platform: process.platform,
        arch: process.arch,
      });
    }
    if (req.method === "POST" && path === "/api/settings") {
      const patch = JSON.parse(await body(req, 20000));
      const switching = "provider" in patch && patch.provider !== providerName();
      const apply = () => settings.update(patch);
      const next = switching ? await mutate(apply) : await apply();
      modelCache = null;
      if ("speechModel" in patch && speech.child) speech.restart().catch(() => {});
      return json(res, 200, { settings: next });
    }
    if (req.method === "GET" && path === "/api/diagnostics") {
      return json(res, 200, await diagnostics());
    }
    if (req.method === "GET" && path === "/api/diagnostics/export") {
      const report = await diagnostics();
      const { runs } = await workspace.getRuns(await workspaceAccount());
      const recentErrors = runs
        .filter((r) => r.errorCode)
        .slice(0, 10)
        .map((r) => `${r.startedAt} ${r.status} ${r.errorCode}`);
      res.writeHead(200, {
        "Content-Type": "text/plain; charset=utf-8",
        "Content-Disposition": 'attachment; filename="jarvis-diagnostics.txt"',
      });
      return res.end(sanitizedReport(report, { provider: providerName(), recentErrors }));
    }
    if (req.method === "POST" && path === "/api/test-connection") {
      const { model } = JSON.parse(await body(req, 2000));
      const started = Date.now();
      const models = await availableModels({ fresh: true });
      const chosen = models.find((m) => m.id === model)?.id || models[0]?.id;
      if (!chosen)
        throw new AuthError("No model is available to test.", "no_models", 409);
      const turn = await provider().agentTurn(
        [{ role: "user", content: "Reply with the single word: ready" }],
        chosen,
        [],
        AbortSignal.any([controller.signal, AbortSignal.timeout(45000)]),
        "You are a connection test. Reply with one word.",
      );
      return json(res, 200, {
        ok: Boolean(turn.text.trim()),
        model: chosen,
        ms: Date.now() - started,
        reply: turn.text.trim().slice(0, 40),
      });
    }
    if (req.method === "POST" && path === "/api/speech/start") {
      await speech.ensure();
      return json(res, 200, await speech.status());
    }
    if (req.method === "POST" && path === "/api/speech/stop") {
      speech.stop();
      return json(res, 200, await speech.status());
    }
    if (req.method === "POST" && path === "/api/speech/download") {
      const { name } = JSON.parse(await body(req, 2000));
      return json(res, 200, speech.startDownload(name));
    }
    if (req.method === "POST" && path === "/api/speech/cancel") {
      speech.cancelDownload();
      return json(res, 200, { ok: true });
    }
    if (req.method === "GET" && path === "/api/export") {
      const data = await workspace.exportAll(await workspaceAccount());
      data.settings = settings.get();
      res.writeHead(200, {
        "Content-Type": "application/json",
        "Content-Disposition": `attachment; filename="jarvis-export-${new Date().toISOString().slice(0, 10)}.json"`,
      });
      return res.end(JSON.stringify(data, null, 2));
    }
    if (req.method === "GET" && path === "/api/workspace/sources") {
      const a = await auth.status();
      const current = await workspaceAccount();
      const sources = [
        ...a.accounts.map((x) => ({ id: x.id, label: "ChatGPT · " + x.label.replace(/^Account \d+ · /, "") })),
        { id: "ollama-local", label: "Local model workspace" },
      ].filter((x) => x.id !== current);
      const counted = await Promise.all(
        sources.map(async (x) => {
          const o = await workspace.overview(x.id);
          return { ...x, chats: o.chats.length, memory: o.memory.length, notes: o.notes.length, projects: o.projects.length };
        }),
      );
      return json(res, 200, { sources: counted.filter((x) => x.chats + x.memory + x.notes + x.projects > 0) });
    }
    if (req.method === "POST" && path === "/api/workspace/copy") {
      const { from } = JSON.parse(await body(req, 2000));
      const a = await auth.status();
      const allowed = ["ollama-local", ...a.accounts.map((x) => x.id)];
      const to = await workspaceAccount();
      if (!allowed.includes(from) || from === to)
        throw new AuthError("Choose another workspace to copy from.", "invalid_source", 400);
      return json(res, 200, await mutate(() => workspace.copyFrom(from, to)));
    }
    if (req.method === "GET" && path === "/api/workspace")
      return json(res, 200, await workspace.overview(await workspaceAccount()));
    if (req.method === "POST" && path === "/api/workspace") {
      const data = JSON.parse(await body(req, 6500000));
      const account = await workspaceAccount();
      if (data.expectedAccount && data.expectedAccount !== account)
        throw new AuthError(
          "The account changed. Open this workspace again.",
          "account_changed",
          409,
        );
      return json(res, 200, await workspace.action(account, data));
    }
    if (req.method === "POST" && path === "/api/images") {
      if (
        (await workspace.get(await workspaceAccount())).enabled.images === false
      )
        throw new AuthError(
          "The image add-on is switched off. Enable it in Add-ons.",
          "addon_disabled",
          409,
        );
      const { query } = JSON.parse(await body(req));
      if (typeof query !== "string" || !query.trim() || query.length > 160)
        throw new AuthError(
          "Enter a topic up to 160 characters.",
          "invalid_query",
          400,
        );
      return json(
        res,
        200,
        await referenceProvider.images(query, controller.signal),
      );
    }
    if (req.method === "POST" && path === "/api/discover") {
      const { query } = JSON.parse(await body(req));
      if (typeof query !== "string" || query.length > 160)
        throw new AuthError(
          "Use a short public topic, up to 160 characters.",
          "invalid_query",
          400,
        );
      return json(
        res,
        200,
        await referenceProvider.lookup(query, controller.signal),
      );
    }
    if (req.method === "POST" && path === "/api/chat") {
      if (accountMutation)
        throw new AuthError(
          "Wait for the account operation to finish.",
          "auth_busy",
          409,
        );
      const data = JSON.parse(await body(req, 4000000));
      if (
        !Array.isArray(data.messages) ||
        !data.messages.length ||
        data.messages.length > MAX_REQUEST_MESSAGES ||
        data.messages.some(
          (m) =>
            !m ||
            !["user", "assistant"].includes(m.role) ||
            typeof m.content !== "string",
        ) ||
        data.messages.at(-1).role !== "user"
      )
        return json(res, 400, {
          error: "This conversation could not be read. Start a new conversation.",
          code: "invalid_conversation",
        });
      if (data.messages.at(-1).content.length > 32000)
        return json(res, 400, {
          error: "Your message is too long. Keep it under 32,000 characters or attach it as a note.",
          code: "message_too_long",
        });
      // Long earlier replies are shortened for the model instead of rejecting
      // the whole conversation; the saved transcript keeps the full text.
      data.messages = data.messages.map((m) =>
        m.content.length > 32000
          ? { role: m.role, content: m.content.slice(0, 31900) + "\n[…shortened]" }
          : { role: m.role, content: m.content },
      );
      if (
        typeof data.model !== "string" ||
        !data.model ||
        data.model.length > 160
      )
        return json(res, 400, { error: "Choose a valid model" });
      if (providerName() === "chatgpt") {
        const s = await auth.status();
        if (s.pending)
          throw new AuthError(
            "Finish or cancel sign-in before chatting.",
            "auth_busy",
            409,
          );
        if (!s.signedIn || !s.planEnabled)
          throw new AuthError(
            "Continue with ChatGPT and enable plan usage before chatting.",
          );
      }
      if (
        data.conversationId !== undefined &&
        (typeof data.conversationId !== "string" ||
          !/^[a-zA-Z0-9-]{1,80}$/.test(data.conversationId))
      )
        throw new AuthError(
          "Invalid conversation id.",
          "invalid_conversation",
          400,
        );
      const account = await workspaceAccount();
      if (accountMutation)
        throw new AuthError(
          "Wait for the account operation to finish.",
          "auth_busy",
          409,
        );
      if (data.expectedAccount && data.expectedAccount !== account)
        throw new AuthError(
          "The account changed. Retry in the current account.",
          "account_changed",
          409,
        );
      activeChats.add(controller);
      res.writeHead(200, { "Content-Type": "application/x-ndjson" });
      res.flushHeaders();
      const signal = AbortSignal.any([
        controller.signal,
        AbortSignal.timeout(180000),
      ]);
      try {
        await runAgent({
          provider: provider(),
          model: data.model,
          messages: data.messages,
          signal,
          emit: (event) => {
            if (!res.destroyed) res.write(JSON.stringify(event) + "\n");
          },
          workspace,
          account,
          conversationId: data.conversationId,
          services: {
            images: referenceProvider,
            web: webProvider,
            weather: weatherProvider,
            maps: mapProvider,
          },
          internet: data.webSearch !== false,
          liveUI: Array.isArray(data.liveUI) ? data.liveUI.slice(0, 12) : [],
          defaultCity: process.env.WEATHER_CITY || "Bangkok",
          timeZone:
            typeof data.timeZone === "string" ? data.timeZone : "Asia/Bangkok",
        });
      } catch (e) {
        if (!res.destroyed)
          res.write(
            JSON.stringify({
              type: "error",
              error: safeError(e),
              code: e.code,
              status: e.status,
              requestId: e.requestId,
              runId: e.runId,
              progress: e.progress,
            }) + "\n",
          );
      } finally {
        activeChats.delete(controller);
      }
      return res.end();
    }
    if (req.method === "POST" && path === "/api/transcribe") {
      const wav = await body(req, 2200000);
      if (
        wav.toString("ascii", 0, 4) !== "RIFF" ||
        wav.toString("ascii", 8, 12) !== "WAVE"
      )
        return json(res, 400, { error: "Expected WAV audio" });
      await speech.ensure();
      const text = await transcribe(
        wav,
        whisper,
        AbortSignal.any([controller.signal, AbortSignal.timeout(90000)]),
      );
      speech.touch();
      return json(res, 200, { text });
    }
    if (req.method === "POST" && path === "/api/speak") {
      const data = JSON.parse(await body(req));
      const text = typeof data.text === "string" ? speakable(data.text) : "";
      if (!text || text.length > 5000)
        return json(res, 400, { error: "Speech must be 1–5000 characters" });
      const s = settings.get();
      const voices = await listVoices();
      const voice =
        typeof data.voice === "string" && voices.some((v) => v.name === data.voice)
          ? data.voice
          : s.ttsVoice;
      const rate = Number.isFinite(data.rate) ? Math.min(320, Math.max(90, data.rate)) : s.ttsRate;
      const audio = await speak(text, controller.signal, { voice, rate });
      res.writeHead(200, { "Content-Type": "audio/wav" });
      return res.end(audio);
    }
    json(res, 404, { error: "Not found" });
  } catch (e) {
    if (!res.headersSent)
      json(res, e.status || 400, { error: safeError(e), code: e.code });
    else res.end();
  }
});
server.listen(port, "127.0.0.1", () =>
  console.log(`JARVIS ${version} → ${origin} (${providerName()})`),
);

for (const signal of ["SIGTERM", "SIGINT"])
  process.once(signal, () => {
    for (const c of activeChats) c.abort();
    speech.stop();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 2000).unref();
  });
