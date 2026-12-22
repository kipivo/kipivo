// Loopback page and synthetic streaming provider for the opt-in desktop tools test.
import { once } from "node:events";
import { createServer } from "node:http";

let request = 0;
const server = createServer(async (req, res) => {
  if (req.url === "/demo") {
    res.writeHead(200, { "content-type": "text/html" });
    res.end("<button onclick=\"this.innerText='Verified'\">Test page</button>");
    return;
  }
  if (req.url === "/slow") {
    // Leave navigation pending until the runner receives the abort.
    res.once("close", () => console.log("closed"));
    console.log("loading");
    return;
  }
  if (req.method !== "POST" || req.url !== "/v1/chat/completions") {
    res.writeHead(404).end();
    return;
  }
  let raw = "";
  for await (const chunk of req.setEncoding("utf8")) raw += chunk;
  const body = JSON.parse(raw);
  const tools = body.tools.map((entry) => entry.function.name);
  const messageText = ({ content }) =>
    Array.isArray(content) ? content.map((part) => part.text).join("") : content;
  const last = messageText(body.messages.at(-1));
  const step = ++request;
  let call;
  if (step === 1 && tools.includes("search") && tools.includes("browser"))
    call = ["search", { pattern: "FindMe" }];
  else if (step === 2 && last === "example.txt:2:FindMe")
    call = ["browser", { action: "open", url: base + "/demo" }];
  else if (step === 3 && last.includes("Test page") && last.includes("ref=e1"))
    call = ["browser", { action: "click", ref: "@e1" }];
  else if (step === 5 && last === "interrupt")
    call = ["browser", { action: "open", url: base + "/slow" }];
  else if (
    step === 6 &&
    last === "resume" &&
    !body.messages.some((m) => messageText(m) === "interrupt")
  )
    call = ["search", { pattern: "^findme$", regex: true, ignoreCase: true }];
  const delta = call
    ? {
        tool_calls: [
          {
            index: 0,
            id: "step_" + step,
            type: "function",
            function: { name: call[0], arguments: JSON.stringify(call[1]) },
          },
        ],
      }
    : {
        content:
          step === 4 && last.includes("Verified")
            ? "done"
            : step === 7 && last === "example.txt:2:FindMe"
              ? "resumed"
              : "failed step " + step,
      };
  res.writeHead(200, { "content-type": "text/event-stream" });
  for (const chunk of [{ role: "assistant" }, delta, null]) {
    const choice = {
      index: 0,
      delta: chunk ?? {},
      finish_reason: chunk ? null : call ? "tool_calls" : "stop",
    };
    res.write(
      "data: " +
        JSON.stringify({
          id: "test",
          model: "fixture",
          object: "chat.completion.chunk",
          created: 1,
          choices: [choice],
        }) +
        "\n\n",
    );
  }
  res.end("data: [DONE]\n\n");
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const base = "http://127.0.0.1:" + server.address().port;
console.log(base);
