// User journeys driven by e2e.mjs. Each run() receives the shared page and helpers.
const userCount = (page) => page.locator(".message.user").count();
const text = (loc) => loc.innerText();

export const journeys = [
  {
    name: "send a message and receive a streamed reply",
    async run({ page, send, lastAssistant, waitIdle, assert }) {
      await send("Hello there");
      // The reply must appear in pieces, before the stream finishes.
      await page.waitForFunction(() => {
        const m = [...document.querySelectorAll(".message.assistant .message-content")].pop();
        return m && m.textContent.startsWith("Echo") && !m.textContent.includes("(turns");
      }, null, { timeout: 5000 });
      await waitIdle();
      const reply = await text(lastAssistant().locator(".message-content"));
      assert(reply.includes("Echo: Hello there"), "reply text: " + reply);
      assert((await lastAssistant().locator(".message-action").count()) >= 3, "reply actions missing");
    },
  },
  {
    name: "copy a reply to the clipboard",
    async run({ page, lastAssistant, assert }) {
      await lastAssistant().getByRole("button", { name: "Copy", exact: true }).click();
      const clip = await page.evaluate(() => navigator.clipboard.readText());
      assert(clip.includes("Echo: Hello there"), "clipboard: " + clip);
    },
  },
  {
    name: "regenerate replaces the last reply without duplicating the question",
    async run({ page, lastAssistant, waitIdle, assert, mock }) {
      const before = mock.stats.chats;
      await lastAssistant().getByRole("button", { name: /Regenerate/ }).click();
      await waitIdle();
      assert(mock.stats.chats === before + 1, "no new request");
      assert((await userCount(page)) === 1, "user messages: " + (await userCount(page)));
      const sentUsers = mock.stats.lastMessages.filter((m) => m.role === "user").length;
      assert(sentUsers === 1, "model saw " + sentUsers + " user turns");
    },
  },
  {
    name: "edit and resend a message",
    async run({ page, lastAssistant, waitIdle, assert }) {
      await page.locator(".message.user").last().getByRole("button", { name: "Edit", exact: true }).click();
      await page.fill(".edit-box textarea", "Edited question");
      await page.click(".edit-box button.planner-add");
      await waitIdle();
      assert((await userCount(page)) === 1, "user messages after edit");
      const reply = await text(lastAssistant().locator(".message-content"));
      assert(reply.includes("Edited question"), reply);
    },
  },
  {
    name: "code blocks are highlighted and copyable",
    async run({ page, send, waitIdle, assert }) {
      await send("CODE please");
      await waitIdle();
      const block = page.locator(".code-block").last();
      await block.waitFor();
      assert((await block.locator(".code-bar span").innerText()).toLowerCase() === "python", "language label");
      assert((await block.locator(".tok-keyword").count()) > 0, "no keyword highlighting");
      await block.getByRole("button", { name: /Copy python block/ }).click();
      const clip = await page.evaluate(() => navigator.clipboard.readText());
      assert(clip.startsWith("def greet"), clip);
    },
  },
  {
    name: "a failed request keeps the message and retry works without duplicates",
    async run({ page, send, lastAssistant, waitIdle, assert, mock }) {
      const users = await userCount(page);
      await send("FAIL500 now");
      await waitIdle();
      const card = lastAssistant().locator(".error-card");
      await card.waitFor();
      assert((await page.locator(".message.user").last().innerText()).includes("FAIL500"), "user message lost");
      assert((await page.locator("#prompt").inputValue()) === "", "composer should stay clear");
      // Retry the same text: the mock fails again, but the transcript must not grow.
      await card.getByRole("button", { name: "Retry" }).first().click();
      await waitIdle();
      assert((await userCount(page)) === users + 1, "duplicate user message after retry");
      assert((await page.locator(".error-card").count()) === 1, "duplicate error cards");
      const sent = mock.stats.lastMessages.filter((m) => m.role === "user" && m.content.includes("FAIL500")).length;
      assert(sent === 1, "model saw failed message " + sent + " times");
    },
  },
  {
    name: "an interrupted stream shows the partial answer and a retry option",
    async run({ page, send, lastAssistant, waitIdle, assert }) {
      await send("DROP the line");
      await waitIdle();
      const reply = lastAssistant();
      await reply.locator(".error-card").waitFor();
      assert((await reply.locator(".message-content").innerText()).includes("Partial answer"), "partial text lost");
      assert(/cut off|went wrong|problem/i.test(await reply.locator(".error-card strong").innerText()), "error title");
    },
  },
  {
    name: "stop generation halts a reply immediately",
    async run({ page, send, lastAssistant, waitIdle, assert }) {
      await send("SLOW story");
      await page.waitForFunction(() => /word3/.test([...document.querySelectorAll(".message.assistant")].pop()?.textContent || ""));
      await page.click("#stop");
      await waitIdle();
      await lastAssistant().locator(".error-card").waitFor();
      assert(/stopped/i.test(await lastAssistant().locator(".error-card strong").innerText()), "stop title");
      const words = (await lastAssistant().locator(".message-content").innerText()).match(/word\d+/g)?.length || 0;
      assert(words < 150, "kept streaming after stop: " + words);
    },
  },
  {
    name: "conversation and draft survive a reload",
    async run({ page, assert, base }) {
      const users = await userCount(page);
      await page.fill("#prompt", "unsent draft text");
      await page.waitForTimeout(400);
      await page.reload();
      await page.waitForFunction(() => document.body.dataset.connected === "true");
      await page.waitForFunction((n) => document.querySelectorAll(".message.user").length === n, users, { timeout: 5000 });
      assert((await page.locator("#prompt").inputValue()) === "unsent draft text", "draft lost");
      assert((await page.locator(".error-card").count()) >= 1, "saved failure not restored");
      await page.fill("#prompt", "");
      await page.dispatchEvent("#prompt", "input");
    },
  },
  {
    name: "search and rename conversations",
    async run({ page, send, waitIdle, assert }) {
      await page.click("#clear");
      await send("Explain Python decorators simply");
      await waitIdle();
      await page.keyboard.press(process.platform === "darwin" ? "Meta+k" : "Control+k");
      await page.locator("#workbench[open]").waitFor();
      await page.fill(".workspace-search", "decorators");
      const row = page.locator(".workspace-row").filter({ hasText: "Python decorators" }).first();
      await row.waitFor();
      await row.getByRole("button", { name: "Rename" }).click();
      await page.fill(".workspace-row .inline-edit", "Decorator notes");
      await page.keyboard.press("Enter");
      await page.locator(".workspace-row strong", { hasText: "Decorator notes" }).waitFor();
      await page.click("#workbench .close-button");
      assert(!(await page.locator("#workbench[open]").count()), "workspace stayed open");
    },
  },
  {
    name: "local service outage shows a recovery action, then reconnects",
    async run({ page, send, lastAssistant, waitIdle, assert, stopServer, startServer }) {
      await stopServer();
      await send("Are you there?");
      await waitIdle().catch(() => {});
      const card = lastAssistant().locator(".error-card");
      await card.waitFor({ timeout: 8000 });
      assert(/couldn’t reach its local service/.test(await card.innerText()), await card.innerText());
      await startServer();
      await card.getByRole("button", { name: "Reconnect" }).click();
      await page.waitForFunction(() => document.body.dataset.connected === "true", null, { timeout: 8000 });
      await card.getByRole("button", { name: "Retry" }).click();
      await waitIdle();
      assert((await text(lastAssistant().locator(".message-content"))).includes("Are you there?"), "retry after reconnect");
    },
  },
  {
    name: "live voice: listen, transcribe once, answer, speak, then release the microphone",
    async run({ page, assert, whisper, lastAssistant }) {
      await page.evaluate(() => (window.__states = []));
      const before = whisper.stats.requests;
      await page.locator("#view-toggle").click();
      await page.locator("#live").click();
      await page.waitForFunction(
        () => [...document.querySelectorAll(".message.user")].some((m) => m.textContent.includes("what time is it")),
        null,
        { timeout: 20000 },
      );
      await page.waitForFunction(() => document.body.dataset.state === "speaking", null, { timeout: 20000 });
      assert(whisper.stats.requests === before + 1, `expected one transcription, got ${whisper.stats.requests - before}`);
      assert(whisper.stats.bytes > 30000, "recording too small to contain the utterance");
      assert((await lastAssistant().locator(".message-content").innerText()).includes("Echo: what time is it"), "no answer to the spoken question");
      // Ending live voice stops speech at once and releases the microphone.
      await page.locator("#live-end").click();
      await page.waitForFunction(() => document.body.dataset.state === "idle", null, { timeout: 3000 });
      const open = await page.evaluate(() => window.__streams.flatMap((s) => s.getTracks()).filter((t) => t.readyState === "live").length);
      assert(open === 0, `${open} microphone track(s) still open`);
      const states = await page.evaluate(() => window.__states);
      for (const s of ["listening", "transcribing", "thinking", "speaking"])
        assert(states.includes(s), `state ${s} never shown: ${states.join(" → ")}`);
      await page.locator("#view-toggle").click();
    },
  },
  {
    name: "speaking can be interrupted by the microphone; dictation fills the box without sending",
    async run({ page, assert, lastAssistant }) {
      const users = await page.locator(".message.user").count();
      await lastAssistant().getByRole("button", { name: /Listen/ }).click();
      await page.waitForFunction(() => document.body.dataset.state === "speaking", null, { timeout: 15000 });
      await page.locator("#mic").click();
      await page.waitForFunction(() => document.body.dataset.state === "listening", null, { timeout: 3000 });
      assert(await page.locator("#voice-stop").isHidden(), "speech kept playing after the interruption");
      await page.waitForTimeout(2500);
      await page.locator("#mic").click();
      await page.waitForFunction(() => document.querySelector("#prompt").value.includes("what time is it"), null, { timeout: 10000 });
      assert((await page.locator(".message.user").count()) === users, "dictation was sent without review");
      const open = await page.evaluate(() => window.__streams.flatMap((s) => s.getTracks()).filter((t) => t.readyState === "live").length);
      assert(open === 0, "microphone left open after dictation");
      await page.fill("#prompt", "");
    },
  },
  {
    name: "map library loads only when a map is shown",
    async run({ page, assert }) {
      assert(!(await page.evaluate(() => Boolean(window.L))), "Leaflet loaded at startup");
      await page.route("https://tile.openstreetmap.org/**", (route) => route.abort());
      await page.evaluate(async () => {
        const { renderMap } = await import("/map-ui.js");
        const host = document.createElement("div");
        const content = document.createElement("div");
        host.append(content);
        host.id = "map-test";
        document.body.append(host);
        renderMap({ title: "Test", description: "", source: "https://www.openstreetmap.org/", lat: 13.75, lon: 100.5, bounds: [13.5, 14, 100.3, 100.8] }, { el: host, content });
      });
      await page.waitForSelector("#map-test .leaflet-container", { timeout: 10000 });
      await page.evaluate(() => {
        document.querySelector("#map-test .map-card").dispatchEvent(new Event("jarvis-dispose"));
        document.querySelector("#map-test").remove();
      });
      await page.unroute("https://tile.openstreetmap.org/**");
    },
  },
  {
    name: "settings: test connection, model list and personalisation",
    async run({ page, assert, base }) {
      await page.keyboard.press("ControlOrMeta+Comma");
      const settings = page.locator("#settings");
      await settings.waitFor({ state: "visible" });
      const models = await page.locator("#model option").allInnerTexts();
      assert(models.some((m) => /recommended/i.test(m)), "no recommended model label: " + models.join(" | "));
      await page.locator("#test-connection").click();
      await page.locator("#test-result[data-ok=true]").waitFor({ timeout: 10000 });
      await page.locator("#pref-style").selectOption("concise");
      await page.locator("#prefs-form").getByRole("button", { name: "Save preferences" }).click();
      await page.locator("#prefs-result", { hasText: "Saved." }).waitFor();
      const ws = await (await page.request.get(base + "api/workspace")).json();
      assert(ws.preferences?.style === "concise", "preference not stored: " + JSON.stringify(ws.preferences));
    },
  },
  {
    name: "advanced: diagnostics run and the exported log is sanitised",
    async run({ page, assert, base }) {
      await page.locator("#tab-advanced").click();
      await page.locator("#run-diagnostics").click();
      await page.waitForFunction(() => document.querySelectorAll("#diagnostics li[data-status]").length >= 6, null, { timeout: 10000 });
      const log = await (await page.request.get(base + "api/diagnostics/export")).text();
      assert(log.includes("JARVIS local service"), "log missing checks");
      assert(!/Hello there|Robin|Echo:/.test(log), "log contains conversation or personal content");
      await page.locator("#tab-basic").click();
    },
  },
  {
    name: "accessibility: every visible control has a name (main view, Settings, setup)",
    async run({ page, assert }) {
      const unnamed = () =>
        page.evaluate(() => {
          const visible = (e) => e.offsetParent !== null || getComputedStyle(e).position === "fixed";
          const name = (e) =>
            (e.getAttribute("aria-label") ||
              (e.getAttribute("aria-labelledby") || "").split(" ").map((id) => document.getElementById(id)?.textContent || "").join(" ") ||
              [...(e.labels || [])].map((l) => l.textContent).join(" ") ||
              (e.closest("label")?.textContent ?? "") ||
              e.textContent ||
              e.title ||
              e.placeholder ||
              e.querySelector("img")?.alt ||
              "").trim();
          const scope = document.querySelector("dialog[open]") || document;
          return [...scope.querySelectorAll("button, a[href], input:not([type=hidden]), select, textarea")]
            .filter(visible)
            .filter((e) => !name(e))
            .map((e) => e.outerHTML.slice(0, 90));
        });
      let missing = await unnamed();
      await page.keyboard.press("ControlOrMeta+Comma");
      await page.locator("#settings").waitFor({ state: "visible" });
      missing = missing.concat(await unnamed());
      await page.locator("#tab-advanced").click();
      missing = missing.concat(await unnamed());
      await page.locator("#tab-basic").click();
      await page.locator("#settings .close-button").click();
      assert(missing.length === 0, "unnamed controls: " + missing.join(" | "));
    },
  },
  {
    name: "phone width (390 px): no sideways scrolling in the main view, Settings or setup",
    async run({ page, assert }) {
      await page.setViewportSize({ width: 390, height: 844 });
      const overflow = () =>
        page.evaluate(() => {
          const wide = [document.documentElement, ...document.querySelectorAll("dialog[open], dialog[open] *")].filter(
            (e) => e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).overflowX !== "hidden" && e.clientWidth > 0 && !e.matches("pre, code, pre *, .code-block *, select"),
          );
          return wide.map((e) => (e.id ? "#" + e.id : e.tagName.toLowerCase() + "." + e.className).slice(0, 60));
        });
      const found = [];
      found.push(...(await overflow()));
      await page.keyboard.press("ControlOrMeta+Comma");
      await page.locator("#settings").waitFor({ state: "visible" });
      found.push(...(await overflow()));
      await page.locator("#settings .close-button").click();
      await page.evaluate(() => document.querySelector("#setup") && document.querySelector("#setup").showModal());
      if (await page.locator("#setup[open]").count()) {
        found.push(...(await overflow()));
        await page.evaluate(() => document.querySelector("#setup").close());
      }
      await page.setViewportSize({ width: 1440, height: 900 });
      assert(found.length === 0, "sideways overflow: " + [...new Set(found)].join(", "));
    },
  },
  {
    name: "export all data, then delete everything only after typing DELETE",
    async run({ page, assert, base }) {
      const exported = await (await page.request.get(base + "api/export")).json();
      assert(exported.format === "jarvis-workspace-export" && exported.conversations?.length > 0, "export missing chats");
      if (!(await page.locator("#settings").isVisible())) await page.keyboard.press("ControlOrMeta+Comma");
      await page.locator("#settings summary", { hasText: "Delete all my data" }).click();
      await page.locator("#delete-confirm").fill("yes");
      await page.locator("#delete-all-form").getByRole("button", { name: "Delete everything" }).click();
      await page.waitForTimeout(400);
      let ws = await (await page.request.get(base + "api/workspace")).json();
      assert(ws.chats.length > 0, "data deleted without the exact confirmation");
      await page.locator("#delete-confirm").fill("DELETE");
      await page.locator("#delete-all-form").getByRole("button", { name: "Delete everything" }).click();
      await page.locator("#delete-result", { hasText: "deleted" }).waitFor();
      ws = await (await page.request.get(base + "api/workspace")).json();
      assert(ws.chats.length === 0, "chats remain after delete-all");
      await page.locator("#settings .close-button").click();
    },
  },
];
