import { mkdir, readFile, writeFile, rename } from "node:fs/promises";
import { basename, join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { publicURL } from "./web.js";
export const BUILTINS = [
  {
    id: "projects",
    name: "Project context",
    icon: "⌘",
    description:
      "Retrieve and maintain technical records for ongoing projects.",
    network: false,
  },
  {
    id: "live_ui",
    name: "Live panels",
    icon: "◴",
    description:
      "Create draggable timers, checklists, calculators, forms and custom interactive dashboards.",
    network: false,
  },
  {
    id: "web",
    name: "Web research",
    icon: "◎",
    description: "Search the internet and read public web pages.",
    network: true,
  },
  {
    id: "images",
    name: "Image gallery",
    icon: "▧",
    description: "Find real photos and display them inline.",
    network: true,
  },
  {
    id: "maps",
    name: "Interactive maps",
    icon: "⌖",
    description: "Explore places with pan and zoom.",
    network: true,
  },
  {
    id: "weather",
    name: "Weather",
    icon: "☀",
    description: "Live temperatures, hourly graphs and a 7-day forecast.",
    network: true,
  },
  {
    id: "planner",
    name: "Local planner",
    icon: "▦",
    description:
      "Open your editable seven-day calendar. Google sync is separate.",
    network: false,
  },
  {
    id: "information",
    name: "Visual answers",
    icon: "◇",
    description: "Research a topic and build an illustrated information card.",
    network: true,
  },
  {
    id: "calculator",
    name: "Calculator",
    icon: "∑",
    description: "Evaluate arithmetic accurately on this Mac.",
    network: false,
  },
  {
    id: "notes",
    name: "Notes",
    icon: "▤",
    description: "Create, search and reopen local notes.",
    network: false,
  },
  {
    id: "memory",
    name: "Personal memory",
    icon: "✧",
    description:
      "Remember facts you explicitly ask Jarvis to save. View or delete them any time.",
    network: false,
  },
];
// Recent conversations stay in the main file; older ones move to an archive
// file so they remain searchable and restorable without being deleted.
export const RECENT_CHATS = 40;
export const MAX_CHAT_MESSAGES = 1000;
const MAX_CHAT_BYTES = 6_000_000;
const PREFERENCE_CHOICES = {
  length: ["short", "balanced", "detailed"],
  style: ["friendly", "professional", "concise", "playful"],
};
export function validatePreferences(value) {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Preferences must be an object.");
  const text = (v, max) =>
    typeof v === "string" ? v.replace(/[\u0000-\u001f]/g, " ").trim().slice(0, max) : "";
  const result = {
    name: text(value.name, 40),
    length: PREFERENCE_CHOICES.length.includes(value.length)
      ? value.length
      : "balanced",
    style: PREFERENCE_CHOICES.style.includes(value.style)
      ? value.style
      : "friendly",
    language: text(value.language, 40),
  };
  return result;
}
const fresh = () => ({
  version: 1,
  enabled: Object.fromEntries(BUILTINS.map((a) => [a.id, true])),
  custom: [],
  memory: [],
  notes: [],
  projects: [],
  chats: [],
});
export function validateAddon(value) {
  if (!value || typeof value !== "object")
    throw new Error("Import an add-on JSON document.");
  const id = String(value.id || "");
  if (!/^[a-z][a-z0-9_]{2,35}$/.test(id) || BUILTINS.some((a) => a.id === id))
    throw new Error(
      "Add-on id must use 3–36 lowercase letters, numbers or underscores, and be unique.",
    );
  if (
    typeof value.name !== "string" ||
    !value.name.trim() ||
    typeof value.description !== "string"
  )
    throw new Error("The add-on needs a name and description.");
  const endpoint = publicURL(value.endpoint);
  if (!endpoint)
    throw new Error("Add-ons must use a public HTTPS JSON endpoint.");
  const parameters = value.parameters || {};
  if (
    typeof parameters !== "object" ||
    Array.isArray(parameters) ||
    Object.keys(parameters).length > 8
  )
    throw new Error("Use at most eight named query parameters.");
  for (const [key, description] of Object.entries(parameters))
    if (
      !/^[a-z][a-z0-9_]{0,35}$/.test(key) ||
      typeof description !== "string" ||
      description.length > 300
    )
      throw new Error(
        "Parameters must have simple names and text descriptions.",
      );
  return {
    id,
    name: value.name.trim().slice(0, 60),
    description: value.description.slice(0, 500),
    endpoint,
    parameters,
    network: true,
    icon: "⊞",
    custom: true,
  };
}
export class Workspace {
  constructor(dir) {
    this.dir = dir;
    this.queue = Promise.resolve();
    this.runQueue = Promise.resolve();
    this.activeRuns = new Set();
  }
  path(account, area = "workspace") {
    const name = createHash("sha256").update(account).digest("hex");
    if (area === "activity") return join(this.dir, "activity", name + ".json");
    if (area === "archive") return join(this.dir, "archive", name + ".json");
    return join(this.dir, name + ".json");
  }
  async load(account, area = "workspace") {
    const empty = () =>
      area === "activity"
        ? { runs: [] }
        : area === "archive"
          ? { chats: [] }
          : fresh();
    await mkdir(
      area === "workspace" ? this.dir : join(this.dir, area),
      { recursive: true, mode: 0o700 },
    );
    const file = this.path(account, area);
    let raw;
    try {
      raw = await readFile(file, "utf8");
    } catch (e) {
      if (e.code === "ENOENT") return empty();
      throw new Error(
        "Could not read your local workspace. Your saved file has been preserved.",
      );
    }
    let data;
    try {
      data = JSON.parse(raw);
      if (!data || typeof data !== "object" || Array.isArray(data))
        throw new SyntaxError("Workspace root is not an object");
    } catch (e) {
      if (area === "activity") return empty();
      // Keep the damaged bytes beside the original and continue with a clean
      // file, so one bad write never locks the user out of the app.
      return this.recover(file, area, empty);
    }
    if (area === "activity")
      return {
        runs: (data.runs || []).map((r) =>
          r.status === "running" && !this.activeRuns.has(r.id)
            ? { ...r, status: "interrupted" }
            : r,
        ),
      };
    if (area === "archive")
      return { chats: Array.isArray(data.chats) ? data.chats : [] };
    return {
      ...fresh(),
      ...data,
      enabled: { ...fresh().enabled, ...data.enabled },
    };
  }
  async recover(file, area, empty) {
    const copy = `${file.slice(0, -5)}.corrupt-${Date.now()}.json`;
    try {
      await rename(file, copy);
    } catch (e) {
      // Another request already moved it; read whatever is there now.
      if (e.code === "ENOENT") {
        try {
          return JSON.parse(await readFile(file, "utf8"));
        } catch {
          return empty();
        }
      }
      throw new Error(
        "Your local workspace file is damaged and could not be set aside.",
      );
    }
    const state = empty();
    if (area === "workspace")
      state.notices = [
        {
          id: randomUUID(),
          type: "recovered",
          file: basename(copy),
          at: new Date().toISOString(),
        },
      ];
    await writeFile(file, JSON.stringify(state), { mode: 0o600 });
    return state;
  }
  async get(account) {
    await this.queue.catch(() => {});
    return this.load(account);
  }
  async getRuns(account) {
    await this.runQueue.catch(() => {});
    return this.load(account, "activity");
  }
  update(account, fn, area = "workspace") {
    const queue = area === "activity" ? "runQueue" : "queue";
    const task = this[queue]
      .catch(() => {})
      .then(async () => {
        const state = await this.load(account, area),
          result = await fn(state),
          tmp = this.path(account, area) + "." + randomUUID() + ".tmp";
        await writeFile(tmp, JSON.stringify(state), { mode: 0o600 });
        await rename(tmp, this.path(account, area));
        return result;
      });
    this[queue] = task;
    return task;
  }
  async writeArea(account, area, state) {
    await mkdir(area === "workspace" ? this.dir : join(this.dir, area), {
      recursive: true,
      mode: 0o700,
    });
    const file = this.path(account, area),
      tmp = file + "." + randomUUID() + ".tmp";
    await writeFile(tmp, JSON.stringify(state), { mode: 0o600 });
    await rename(tmp, file);
  }
  async allChats(account) {
    const [s, archive] = await Promise.all([
      this.get(account),
      this.load(account, "archive"),
    ]);
    return [...s.chats, ...archive.chats];
  }
  async searchChats(account, query) {
    const q = typeof query === "string" ? query.trim().toLowerCase() : "";
    if (!q || q.length > 200) return [];
    const terms = q.split(/\s+/).filter(Boolean).slice(0, 8);
    const results = [];
    for (const chat of await this.allChats(account)) {
      const title = chat.title.toLowerCase();
      let score = terms.every((t) => title.includes(t)) ? 10 : 0,
        snippet = "";
      for (const m of chat.history) {
        const text = m.content.toLowerCase();
        if (terms.every((t) => text.includes(t))) {
          score += 1;
          if (!snippet) {
            const at = Math.max(0, text.indexOf(terms[0]) - 60);
            snippet = m.content.slice(at, at + 180).replace(/\s+/g, " ");
          }
        }
      }
      if (score)
        results.push({
          id: chat.id,
          title: chat.title,
          updatedAt: chat.updatedAt,
          snippet,
          score,
        });
    }
    return results
      .sort((a, b) => b.score - a.score || b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, 30);
  }
  // Copies conversations, memories, notes and projects from another workspace
  // (for example after switching provider). Items already present are skipped;
  // nothing is removed from either workspace.
  async copyFrom(from, to) {
    const [source, sourceArchive] = await Promise.all([
      this.get(from),
      this.load(from, "archive"),
    ]);
    const counts = { chats: 0, memory: 0, notes: 0, projects: 0 };
    await this.update(to, async (s) => {
      const archive = await this.load(to, "archive");
      const have = new Set([...s.chats, ...archive.chats].map((c) => c.id));
      for (const chat of [...source.chats, ...sourceArchive.chats])
        if (!have.has(chat.id)) {
          archive.chats.push(chat);
          counts.chats++;
        }
      archive.chats.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
      for (const m of source.memory)
        if (s.memory.length < 100 && !s.memory.some((x) => x.text.toLowerCase() === m.text.toLowerCase())) {
          s.memory.push(m);
          counts.memory++;
        }
      for (const n of source.notes)
        if (s.notes.length < 100 && !s.notes.some((x) => x.id === n.id || (x.title === n.title && x.content === n.content))) {
          s.notes.push(n);
          counts.notes++;
        }
      for (const p of source.projects || [])
        if (s.projects.length < 40 && !s.projects.some((x) => x.name.toLowerCase() === p.name.toLowerCase())) {
          s.projects.push(p);
          counts.projects++;
        }
      // Copied chats go to the archive list first, then the newest return to recent.
      const merged = [...s.chats, ...archive.chats].sort((a, b) =>
        String(b.updatedAt).localeCompare(String(a.updatedAt)),
      );
      s.chats = merged.slice(0, RECENT_CHATS);
      archive.chats = merged.slice(RECENT_CHATS);
      await this.writeArea(to, "archive", archive);
    });
    return counts;
  }
  async exportAll(account) {
    const [s, archive, { runs }] = await Promise.all([
      this.get(account),
      this.load(account, "archive"),
      this.getRuns(account),
    ]);
    return {
      format: "jarvis-workspace-export",
      version: 1,
      exportedAt: new Date().toISOString(),
      preferences: s.preferences || null,
      enabled: s.enabled,
      customAddons: s.custom,
      memory: s.memory,
      notes: s.notes,
      projects: s.projects,
      conversations: [...s.chats, ...archive.chats],
      activity: runs,
    };
  }
  updateRuns(account, fn) {
    return this.update(account, fn, "activity");
  }
  async action(account, data) {
    if (!data || typeof data.action !== "string")
      throw new Error("Choose a workspace action.");
    if (data.action === "getChat") {
      const s = await this.get(account);
      const found = s.chats.find((c) => c.id === data.id);
      if (found) return found;
      const archive = await this.load(account, "archive");
      return archive.chats.find((c) => c.id === data.id) || null;
    }
    if (data.action === "searchChats") return this.searchChats(account, data.query);
    if (data.action === "exportAll") return this.exportAll(account);
    return this.update(account, async (s) => {
      if (data.action === "settings") {
        for (const [id, enabled] of Object.entries(data.enabled || {})) {
          if (
            typeof enabled === "boolean" &&
            (BUILTINS.some((a) => a.id === id) ||
              s.custom.some((a) => a.id === id))
          )
            s.enabled[id] = enabled;
        }
        return { enabled: s.enabled };
      }
      if (data.action === "install") {
        const addon = validateAddon(data.manifest);
        if (s.custom.some((a) => a.id === addon.id))
          throw new Error("An add-on with this id is already installed.");
        if (s.custom.length >= 12)
          throw new Error(
            "Remove an add-on before installing more than twelve.",
          );
        s.custom.push(addon);
        s.enabled[addon.id] = false;
        return addon;
      }
      if (data.action === "uninstall") {
        s.custom = s.custom.filter((a) => a.id !== data.id);
        delete s.enabled[data.id];
        return { ok: true };
      }
      if (data.action === "remember") {
        if (
          typeof data.text !== "string" ||
          !data.text.trim() ||
          data.text.length > 1000
        )
          throw new Error("Use a memory up to 1,000 characters.");
        const existing = s.memory.find(
          (m) => m.text.toLowerCase() === data.text.trim().toLowerCase(),
        );
        if (existing) return existing;
        if (s.memory.length >= 100)
          throw new Error("Memory is full. Remove an older fact first.");
        const item = {
          id: randomUUID(),
          text: data.text.trim(),
          createdAt: new Date().toISOString(),
        };
        s.memory.push(item);
        return item;
      }
      if (data.action === "forget") {
        s.memory = s.memory.filter((m) => m.id !== data.id);
        return { ok: true };
      }
      if (data.action === "saveNote") {
        if (
          typeof data.title !== "string" ||
          !data.title.trim() ||
          typeof data.content !== "string" ||
          data.content.length > 20000
        )
          throw new Error("A note needs a title and up to 20,000 characters.");
        const existing = s.notes.find(
          (n) =>
            n.title === data.title.slice(0, 150) && n.content === data.content,
        );
        if (existing) return existing;
        if (s.notes.length >= 100)
          throw new Error("Your notebook is full. Remove a note first.");
        const note = {
          id: randomUUID(),
          title: data.title.slice(0, 150),
          content: data.content,
          updatedAt: new Date().toISOString(),
        };
        s.notes.unshift(note);
        return note;
      }
      if (data.action === "deleteNote") {
        s.notes = s.notes.filter((n) => n.id !== data.id);
        return { ok: true };
      }
      if (data.action === "saveProject") {
        if (
          typeof data.name !== "string" ||
          !data.name.trim() ||
          data.name.length > 100 ||
          typeof data.context !== "string" ||
          !data.context.trim() ||
          data.context.length > 10000
        )
          throw new Error(
            "A project needs a name and up to 10,000 characters of context.",
          );
        const aliases = data.aliases || [];
        if (
          !Array.isArray(aliases) ||
          aliases.length > 10 ||
          aliases.some(
            (a) => typeof a !== "string" || !a.trim() || a.length > 100,
          )
        )
          throw new Error("Use up to ten short project aliases.");
        const existing = s.projects.find(
          (p) => p.name.toLowerCase() === data.name.trim().toLowerCase(),
        );
        if (!existing && s.projects.length >= 40)
          throw new Error("Remove a project before saving more than forty.");
        const project = {
          id: existing?.id || randomUUID(),
          name: existing?.name || data.name.trim(),
          aliases: data.aliases || existing?.aliases || [],
          context: data.context,
          updatedAt: new Date().toISOString(),
        };
        s.projects = s.projects.filter((p) => p.id !== project.id);
        s.projects.push(project);
        return project;
      }
      if (data.action === "deleteProject") {
        s.projects = s.projects.filter((p) => p.id !== data.id);
        return { ok: true };
      }
      if (data.action === "saveChat") {
        const c = data.chat;
        if (
          !c ||
          typeof c.id !== "string" ||
          !/^[a-zA-Z0-9-]{1,80}$/.test(c.id) ||
          !Array.isArray(c.history) ||
          c.history.length > MAX_CHAT_MESSAGES ||
          !Array.isArray(c.turns) ||
          c.turns.length > MAX_CHAT_MESSAGES + 2
        )
          throw new Error("Invalid conversation.");
        if (
          c.history.some(
            (m) =>
              !["user", "assistant"].includes(m.role) ||
              typeof m.content !== "string" ||
              m.content.length > 50000,
          )
        )
          throw new Error("Invalid conversation messages.");
        const archive = await this.load(account, "archive");
        const previous =
          s.chats.find((x) => x.id === c.id) ||
          archive.chats.find((x) => x.id === c.id);
        const chat = {
          id: c.id,
          title: String(
            c.title || previous?.title || "New conversation",
          ).slice(0, 90),
          // A title the user typed is never replaced by an automatic one.
          titleLocked: Boolean(previous?.titleLocked),
          history: c.history,
          turns: c.turns,
          updatedAt: new Date().toISOString(),
        };
        if (chat.titleLocked) chat.title = previous.title;
        if (JSON.stringify(chat).length > MAX_CHAT_BYTES)
          throw new Error(
            "This conversation is too large to save. Export it before starting a new chat.",
          );
        s.chats = s.chats.filter((x) => x.id !== chat.id);
        s.chats.unshift(chat);
        // Older conversations move to the archive file instead of being deleted.
        const overflow = s.chats.slice(RECENT_CHATS);
        const wasArchived = archive.chats.some((x) => x.id === chat.id);
        if (overflow.length || wasArchived) {
          s.chats = s.chats.slice(0, RECENT_CHATS);
          archive.chats = [
            ...overflow,
            ...archive.chats.filter(
              (x) =>
                x.id !== chat.id && !overflow.some((o) => o.id === x.id),
            ),
          ];
          await this.writeArea(account, "archive", archive);
        }
        return { id: chat.id, updatedAt: chat.updatedAt, title: chat.title };
      }
      if (data.action === "renameChat") {
        const title = typeof data.title === "string" ? data.title.trim() : "";
        if (!title || title.length > 90)
          throw new Error("Use a conversation name of 1–90 characters.");
        const archive = await this.load(account, "archive");
        const chat =
          s.chats.find((c) => c.id === data.id) ||
          archive.chats.find((c) => c.id === data.id);
        if (!chat) throw new Error("That conversation no longer exists.");
        chat.title = title;
        chat.titleLocked = true;
        if (archive.chats.includes(chat))
          await this.writeArea(account, "archive", archive);
        return { id: chat.id, title };
      }
      if (data.action === "deleteChat") {
        s.chats = s.chats.filter((c) => c.id !== data.id);
        const archive = await this.load(account, "archive");
        if (archive.chats.some((c) => c.id === data.id)) {
          archive.chats = archive.chats.filter((c) => c.id !== data.id);
          await this.writeArea(account, "archive", archive);
        }
        return { ok: true };
      }
      if (data.action === "updateMemory") {
        const item = s.memory.find((m) => m.id === data.id);
        if (!item) throw new Error("That memory no longer exists.");
        const text = typeof data.text === "string" ? data.text.trim() : "";
        if (!text || text.length > 1000)
          throw new Error("Use a memory up to 1,000 characters.");
        if (
          s.memory.some(
            (m) => m.id !== item.id && m.text.toLowerCase() === text.toLowerCase(),
          )
        )
          throw new Error("You already have a memory with that text.");
        item.text = text;
        item.updatedAt = new Date().toISOString();
        return item;
      }
      if (data.action === "updateNote") {
        const note = s.notes.find((n) => n.id === data.id);
        if (!note) throw new Error("That note no longer exists.");
        if (
          typeof data.title !== "string" ||
          !data.title.trim() ||
          typeof data.content !== "string" ||
          data.content.length > 20000
        )
          throw new Error("A note needs a title and up to 20,000 characters.");
        note.title = data.title.trim().slice(0, 150);
        note.content = data.content;
        note.updatedAt = new Date().toISOString();
        return note;
      }
      if (data.action === "dismissNotice") {
        s.notices = (s.notices || []).filter((n) => n.id !== data.id);
        return { ok: true };
      }
      if (data.action === "savePreferences") {
        s.preferences = validatePreferences(data.preferences);
        return s.preferences;
      }
      if (data.action === "deleteAll") {
        if (data.confirm !== "DELETE")
          throw new Error("Type DELETE to confirm erasing this workspace.");
        for (const key of Object.keys(s)) delete s[key];
        Object.assign(s, fresh());
        await this.writeArea(account, "archive", { chats: [] });
        await this.updateRuns(account, (r) => {
          r.runs = [];
        });
        return { ok: true };
      }
      throw new Error("Unknown workspace action.");
    });
  }
  async overview(account) {
    const [s, { runs }, archive] = await Promise.all([
      this.get(account),
      this.getRuns(account),
      this.load(account, "archive"),
    ]);
    return {
      addons: [...BUILTINS, ...s.custom].map((a) => ({
        ...a,
        enabled: s.enabled[a.id] !== false,
      })),
      memory: s.memory,
      notes: s.notes,
      projects: s.projects,
      runs,
      chats: [...s.chats, ...archive.chats].map(({ id, title, updatedAt }) => ({
        id,
        title,
        updatedAt,
      })),
      preferences: s.preferences || null,
      notices: s.notices || [],
    };
  }
}
