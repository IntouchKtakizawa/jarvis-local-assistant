import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, readdir, readFile, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import {
  Workspace,
  RECENT_CHATS,
  validatePreferences,
} from "../server/workspace.js";

const account = "acct-1";
const hash = createHash("sha256").update(account).digest("hex");
async function withWorkspace(fn) {
  const dir = await mkdtemp(join(tmpdir(), "jarvis-storage-"));
  try {
    await fn(new Workspace(dir), dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
const chat = (id, text = "hello") => ({
  id,
  title: "Chat " + id,
  history: [
    { role: "user", content: text },
    { role: "assistant", content: "reply to " + text },
  ],
  turns: [
    { role: "user", text, events: [] },
    { role: "assistant", text: "reply to " + text, events: [] },
  ],
});

test("saving past the recent limit archives older conversations instead of deleting them", async () => {
  await withWorkspace(async (w) => {
    const total = RECENT_CHATS + 5;
    for (let i = 0; i < total; i++)
      await w.action(account, { action: "saveChat", chat: chat("c" + i, "topic" + i) });
    const overview = await w.overview(account);
    assert.equal(overview.chats.length, total);
    const oldest = await w.action(account, { action: "getChat", id: "c0" });
    assert.equal(oldest.history[0].content, "topic0");
    const main = await w.get(account);
    assert.equal(main.chats.length, RECENT_CHATS);
    // Continuing an archived chat brings it back to the recent list once.
    await w.action(account, { action: "saveChat", chat: chat("c0", "topic0") });
    const after = await w.overview(account);
    assert.equal(after.chats.length, total);
    assert.equal(after.chats.filter((c) => c.id === "c0").length, 1);
    assert.equal(after.chats[0].id, "c0");
  });
});

test("conversations longer than the old 39-exchange limit can be saved", async () => {
  await withWorkspace(async (w) => {
    const long = chat("long");
    long.history = Array.from({ length: 300 }, (_, i) => ({
      role: i % 2 ? "assistant" : "user",
      content: "message " + i,
    }));
    long.turns = long.history.map((m) => ({ role: m.role, text: m.content, events: [] }));
    await w.action(account, { action: "saveChat", chat: long });
    const saved = await w.action(account, { action: "getChat", id: "long" });
    assert.equal(saved.history.length, 300);
  });
});

test("a damaged workspace file is set aside and the app continues", async () => {
  await withWorkspace(async (w, dir) => {
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, hash + ".json"), "{not json");
    const overview = await w.overview(account);
    assert.equal(overview.notices.length, 1);
    assert.equal(overview.notices[0].type, "recovered");
    const files = await readdir(dir);
    const copy = files.find((f) => f.includes(".corrupt-"));
    assert.ok(copy, "damaged copy kept");
    assert.equal(await readFile(join(dir, copy), "utf8"), "{not json");
    await w.action(account, { action: "remember", text: "I like tea" });
    await w.action(account, { action: "dismissNotice", id: overview.notices[0].id });
    const after = await w.overview(account);
    assert.equal(after.notices.length, 0);
    assert.equal(after.memory.length, 1);
  });
});

test("a version-1 workspace from an older build loads without losing data", async () => {
  await withWorkspace(async (w, dir) => {
    await mkdir(dir, { recursive: true });
    // Shape observed in an existing install: no projects, preferences or notices.
    const legacy = {
      version: 1,
      enabled: { web: false, memory: true, exchange_rates: true },
      custom: [],
      memory: [{ id: "m1", text: "Prefers metric units", createdAt: "2026-11-01T00:00:00.000Z" }],
      notes: [{ id: "n1", title: "Trip", content: "Kyoto", updatedAt: "2026-11-01T00:00:00.000Z" }],
      chats: [{ ...chat("old1"), updatedAt: "2026-11-02T00:00:00.000Z" }],
    };
    await writeFile(join(dir, hash + ".json"), JSON.stringify(legacy));
    const o = await w.overview(account);
    assert.equal(o.memory[0].text, "Prefers metric units");
    assert.equal(o.notes[0].content, "Kyoto");
    assert.equal(o.chats[0].id, "old1");
    assert.deepEqual(o.projects, []);
    assert.equal(o.addons.find((a) => a.id === "web").enabled, false);
    assert.equal(o.preferences, null);
    // Saving another chat keeps the legacy chat and its fields.
    await w.action(account, { action: "saveChat", chat: chat("new1") });
    const old = await w.action(account, { action: "getChat", id: "old1" });
    assert.equal(old.history.length, 2);
  });
});

test("rename locks the title; search finds titles and message text across the archive", async () => {
  await withWorkspace(async (w) => {
    await w.action(account, { action: "saveChat", chat: chat("py", "How do Python decorators work?") });
    await w.action(account, { action: "renameChat", id: "py", title: "Decorators" });
    await w.action(account, { action: "saveChat", chat: { ...chat("py", "How do Python decorators work?"), title: "Auto title" } });
    const saved = await w.action(account, { action: "getChat", id: "py" });
    assert.equal(saved.title, "Decorators");
    for (let i = 0; i < RECENT_CHATS + 1; i++)
      await w.action(account, { action: "saveChat", chat: chat("f" + i) });
    const results = await w.action(account, { action: "searchChats", query: "python" });
    assert.equal(results[0].id, "py");
    assert.match(results[0].snippet, /Python/);
    assert.deepEqual(await w.action(account, { action: "searchChats", query: "" }), []);
  });
});

test("memories and notes can be edited without creating duplicates", async () => {
  await withWorkspace(async (w) => {
    const a = await w.action(account, { action: "remember", text: "Likes tea" });
    const b = await w.action(account, { action: "remember", text: "Lives in Bangkok" });
    await w.action(account, { action: "updateMemory", id: a.id, text: "Likes green tea" });
    await assert.rejects(
      w.action(account, { action: "updateMemory", id: b.id, text: "likes GREEN tea" }),
      /already have/,
    );
    const note = await w.action(account, { action: "saveNote", title: "T", content: "x" });
    await w.action(account, { action: "updateNote", id: note.id, title: "Title", content: "body" });
    const o = await w.overview(account);
    assert.equal(o.memory.find((m) => m.id === a.id).text, "Likes green tea");
    assert.equal(o.notes[0].title, "Title");
  });
});

test("export includes every conversation; delete-all requires typed confirmation", async () => {
  await withWorkspace(async (w) => {
    for (let i = 0; i < RECENT_CHATS + 2; i++)
      await w.action(account, { action: "saveChat", chat: chat("e" + i) });
    await w.action(account, { action: "remember", text: "Fact" });
    await w.action(account, { action: "savePreferences", preferences: { name: "Ann", length: "short" } });
    const data = await w.action(account, { action: "exportAll" });
    assert.equal(data.format, "jarvis-workspace-export");
    assert.equal(data.conversations.length, RECENT_CHATS + 2);
    assert.equal(data.memory.length, 1);
    assert.equal(data.preferences.name, "Ann");
    await assert.rejects(w.action(account, { action: "deleteAll", confirm: "yes" }), /DELETE/);
    assert.equal((await w.overview(account)).memory.length, 1);
    await w.action(account, { action: "deleteAll", confirm: "DELETE" });
    const o = await w.overview(account);
    assert.equal(o.chats.length, 0);
    assert.equal(o.memory.length, 0);
    assert.equal(o.preferences, null);
  });
});

test("preferences are validated to known choices and bounded text", () => {
  const p = validatePreferences({
    name: "  Kenta\u0007 ",
    length: "huge",
    style: "concise",
    language: "Thai",
    extra: "ignored",
  });
  assert.deepEqual(p, { name: "Kenta", length: "balanced", style: "concise", language: "Thai" });
  assert.throws(() => validatePreferences(null));
});
