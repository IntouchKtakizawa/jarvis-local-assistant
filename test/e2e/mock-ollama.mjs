// A scripted stand-in for the Ollama HTTP API, used only by the end-to-end
// tests. JARVIS talks to it through its normal Ollama adapter, so no test
// code ships inside the app. Behaviour is chosen by words in the last user
// message: FAIL500, SLOW, DROP, CODE; anything else is echoed back.
import http from "node:http";

export function startMockOllama(port = 0) {
  const stats = { chats: 0, lastMessages: [] };
  const server = http.createServer(async (req, res) => {
    if (req.method === "GET" && req.url === "/") return res.end("Ollama is running");
    if (req.method === "GET" && req.url === "/api/version")
      return res.end(JSON.stringify({ version: "0.9.0-mock" }));
    if (req.method === "GET" && req.url === "/api/tags")
      return res.end(
        JSON.stringify({
          models: [
            { name: "mock-small:latest", size: 1_900_000_000, details: { parameter_size: "3B" } },
            { name: "mock-large:latest", size: 4_700_000_000, details: { parameter_size: "8B" } },
          ],
        }),
      );
    if (req.method === "POST" && req.url === "/api/chat") {
      let body = "";
      for await (const c of req) body += c;
      const data = JSON.parse(body);
      stats.chats++;
      stats.lastMessages = data.messages;
      const last = [...data.messages].reverse().find((m) => m.role === "user")?.content || "";
      if (/FAIL500/.test(last)) {
        res.writeHead(500, { "Content-Type": "application/json" });
        return res.end(JSON.stringify({ error: "mock internal error" }));
      }
      res.writeHead(200, { "Content-Type": "application/x-ndjson" });
      const send = (content, done = false) =>
        res.write(JSON.stringify({ message: { role: "assistant", content }, done }) + "\n");
      const pause = (ms) => new Promise((r) => setTimeout(r, ms));
      if (/DROP/.test(last)) {
        send("Partial answer before the line drops");
        await pause(50);
        return res.destroy();
      }
      if (/SLOW/.test(last)) {
        for (let i = 0; i < 200 && !res.destroyed; i++) {
          send(`word${i} `);
          await pause(60);
        }
        if (!res.destroyed) send("", true);
        return res.end();
      }
      if (/CODE/.test(last)) {
        send("Here is code:\n\n```python\n");
        await pause(20);
        send("def greet(name):\n    # say hello\n    return f\"hi {name}\"\n```\n");
        send("", true);
        return res.end();
      }
      const reply = `Echo: ${last.slice(0, 200)} (turns ${data.messages.filter((m) => m.role === "user").length})`;
      for (const piece of reply.match(/.{1,12}/gs)) {
        send(piece);
        await pause(15);
      }
      send("", true);
      return res.end();
    }
    res.writeHead(404);
    res.end("not found");
  });
  return new Promise((resolve) =>
    server.listen(port, "127.0.0.1", () =>
      resolve({ server, stats, url: `http://127.0.0.1:${server.address().port}` }),
    ),
  );
}

// A stand-in for whisper.cpp's whisper-server: answers the health probe and
// returns a fixed transcript for every recording it receives.
export function startMockWhisper(port = 0) {
  const stats = { requests: 0, bytes: 0, text: "what time is it" };
  const server = http.createServer(async (req, res) => {
    if (req.method === "GET" && req.url === "/") return res.end("whisper mock");
    if (req.method === "POST" && req.url === "/inference") {
      let size = 0;
      for await (const chunk of req) size += chunk.length;
      stats.requests++;
      stats.bytes = size;
      res.setHeader("Content-Type", "application/json");
      return res.end(JSON.stringify({ text: stats.text }));
    }
    res.writeHead(404);
    res.end("not found");
  });
  return new Promise((resolve) =>
    server.listen(port, "127.0.0.1", () =>
      resolve({ server, stats, url: `http://127.0.0.1:${server.address().port}` }),
    ),
  );
}
