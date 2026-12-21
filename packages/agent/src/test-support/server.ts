import { once } from "node:events";
import { createServer, type IncomingHttpHeaders, type ServerResponse } from "node:http";
import { onTestFinished } from "vitest";

export type Request = {
  model: string;
  messages: {
    role: string;
    content: string | { type: string; text: string }[];
    tool_call_id?: string;
  }[];
  tools?: { function: { name: string } }[];
};

export async function endpoint(
  handle: (body: Request, response: ServerResponse, headers: IncomingHttpHeaders) => void,
) {
  const server = createServer(async (request, response) => {
    if (request.method !== "POST" || request.url !== "/v1/chat/completions") {
      response.writeHead(404).end();
      return;
    }
    let raw = "";
    for await (const chunk of request.setEncoding("utf8")) raw += chunk;
    handle(JSON.parse(raw), response, request.headers);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  onTestFinished(() => {
    server.close();
    server.closeAllConnections();
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No address");
  return {
    model: "sample-model",
    apiKey: "",
    contextWindow: 8192,
    baseUrl: "http://127.0.0.1:" + address.port + "/v1",
  };
}

export function stream(
  response: ServerResponse,
  parts: string[] | { name: string; args: object },
  tokens = 120,
) {
  response.writeHead(200, { "content-type": "text/event-stream" });
  function chunk(choices: unknown[], usage?: unknown) {
    response.write(
      "data: " +
        JSON.stringify({
          id: "sample",
          model: "sample-model",
          object: "chat.completion.chunk",
          created: 1,
          choices,
          usage,
        }) +
        "\n\n",
    );
  }
  const deltas = Array.isArray(parts)
    ? parts.map((content) => ({ content }))
    : [
        {
          tool_calls: [
            {
              index: 0,
              id: "call_1",
              type: "function",
              function: { name: parts.name, arguments: JSON.stringify(parts.args) },
            },
          ],
        },
      ];
  for (const delta of [{ role: "assistant" }, ...deltas])
    chunk([{ index: 0, delta, finish_reason: null }]);
  chunk([{ index: 0, delta: {}, finish_reason: Array.isArray(parts) ? "stop" : "tool_calls" }]);
  chunk([], { prompt_tokens: tokens - 10, completion_tokens: 10, total_tokens: tokens });
  response.end("data: [DONE]\n\n");
}
