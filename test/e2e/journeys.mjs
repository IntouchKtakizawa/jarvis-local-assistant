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
    async run({ page, assert }) {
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
];
