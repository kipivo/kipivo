import { describe, expect, spyOn, test } from "bun:test";
import {
  BotRuntimeError,
  createDefaultBotRuntime,
  providerRuntime,
  type BotRuntime,
  type BotRuntimeEvent,
  type BotTurnHooks,
} from "./index";

const apiKey = "fixture-cloud-bot-key";
const input = {
  turnId: "user-message-id",
  systemPrompt: "You are the Space's team Bot.",
  history: [{ role: "assistant", content: "I can help with that." }] as const,
  prompt: "Please prepare a release note.",
};

type RequestBody = {
  model: string;
  messages: { role: string; content?: string }[];
  tools: { function: { name: string } }[];
};

type Reply = (request: Request) => Response | Promise<Response>;
const encoder = new TextEncoder();

function frame(delta: object, finish: string | null = null): Uint8Array {
  const data = {
    id: "chatcmpl-fixture",
    object: "chat.completion.chunk",
    created: 0,
    model: "fixture-model",
    choices: [{ index: 0, delta, finish_reason: finish }],
  };
  return encoder.encode(`data: ${JSON.stringify(data)}\n\n`);
}

function stream(chunks: Uint8Array[], finish?: string) {
  return new Response(
    new ReadableStream({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(chunk);
        if (finish) {
          controller.enqueue(frame({}, finish));
          controller.enqueue(encoder.encode("data: [DONE]\n\n"));
        }
        controller.close();
      },
    }),
    { headers: { "Content-Type": "text/event-stream" } },
  );
}

function toolCall(index: number, name: string, args: object) {
  return {
    index,
    id: `call_${name}_${index}`,
    type: "function",
    function: { name, arguments: JSON.stringify(args) },
  };
}

function tools(...calls: ReturnType<typeof toolCall>[]) {
  return stream([frame({ tool_calls: calls })], "tool_calls");
}

async function withRuntime(
  replies: readonly Reply[],
  run: (runtime: BotRuntime, requests: RequestBody[]) => Promise<void>,
) {
  const requests: RequestBody[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (
        request.headers.get("Authorization") !== `Bearer ${apiKey}` ||
        new URL(request.url).pathname !== "/v1/chat/completions"
      ) {
        return new Response(null, { status: 400 });
      }
      const reply = replies[requests.length];
      requests.push((await request.json()) as RequestBody);
      return reply ? reply(request) : new Response(null, { status: 400 });
    },
  });
  try {
    const runtime = createDefaultBotRuntime({
      KIPIVO_BOT_API_KEY: apiKey,
      KIPIVO_BOT_MODEL: "fixture-model",
      KIPIVO_BOT_BASE_URL: `${server.url.origin}/v1`,
    });
    if (!runtime) throw new Error("Fixture is missing runtime configuration");
    await run(runtime, requests);
  } finally {
    await server.stop(true);
  }
}

function hooks(overrides: Partial<BotTurnHooks> = {}): BotTurnHooks {
  return {
    onEvent() {},
    async workspaceContext() {
      throw new Error("Unexpected context call");
    },
    async dispatchRun() {
      throw new Error("Unexpected dispatch");
    },
    ...overrides,
  };
}

function dispatchCall(index = 0) {
  return toolCall(index, "dispatch_run", { prompt: "Update the release note" });
}

describe("cloud Bot runtime", () => {
  test("streams assistant text and delegates reads and approved dispatch to the host", async () => {
    await withRuntime(
      [
        () => tools(toolCall(0, "workspace_context", { query: "the release" })),
        () => tools(dispatchCall(), dispatchCall(1)),
        () => stream([frame({ content: "Run " }), frame({ content: "queued." })], "stop"),
      ],
      async (runtime, requests) => {
        const events: BotRuntimeEvent[] = [];
        const dispatches: string[] = [];
        const turn = runtime.start(
          input,
          hooks({
            onEvent: (event) => void events.push(event),
            async workspaceContext({ query }) {
              expect(query).toBe("the release");
              return "Visible release context";
            },
            async dispatchRun({ prompt, idempotencyKey }) {
              expect(idempotencyKey).toBe(input.turnId);
              dispatches.push(prompt);
              return { status: "queued", runId: "fixture-run" };
            },
          }),
        );
        expect(await turn.result).toEqual({
          text: "Run queued.",
          dispatch: { status: "queued", runId: "fixture-run" },
        });
        expect(events).toEqual([
          { type: "text_delta", delta: "Run " },
          { type: "text_delta", delta: "queued." },
        ]);
        expect(dispatches).toEqual(["Update the release note"]);
        expect(requests[0]?.messages).toContainEqual({
          role: "system",
          content: input.systemPrompt,
        });
        expect(
          requests[0]?.messages.some(({ content }) => content === input.history[0].content),
        ).toBe(true);
        expect(requests[0]?.tools.map((tool) => tool.function.name)).toEqual([
          "workspace_context",
          "dispatch_run",
        ]);
        expect(requests[1]?.messages.map((message) => message.content)).toContain(
          "Visible release context",
        );
        expect(JSON.stringify(requests)).not.toContain(apiKey);
        expect(turn.steer("Already settled")).toBe(false);
      },
    );
  });

  test("read-only analysis sends no tools even when the host has tool handlers", async () => {
    await withRuntime(
      [() => stream([frame({ content: "Fixture review." })], "stop")],
      async (runtime, requests) => {
        const unavailable = async (): Promise<never> => {
          throw new Error("A read-only analysis tried to execute a tool");
        };
        const turn = runtime.start(
          { ...input, history: [], readOnly: true },
          hooks({ mcpCatalog: unavailable, mcpCall: unavailable, spawnSubagent: unavailable }),
        );
        expect(await turn.result).toEqual({ text: "Fixture review.", dispatch: undefined });
        expect(requests).toHaveLength(1);
        expect(requests[0]?.tools ?? []).toEqual([]);
      },
    );
  });

  test("retries a truncated stream once and clears the partial answer", async () => {
    await withRuntime(
      [
        () => stream([frame({ content: "partial" })]),
        () => stream([frame({ content: "ready" })], "stop"),
      ],
      async (runtime, requests) => {
        const events: BotRuntimeEvent[] = [];
        const turn = runtime.start(input, hooks({ onEvent: (event) => void events.push(event) }));
        expect((await turn.result).text).toBe("ready");
        expect(requests).toHaveLength(2);
        expect(events).toEqual([
          { type: "text_delta", delta: "partial" },
          { type: "text_reset" },
          { type: "text_delta", delta: "ready" },
        ]);
      },
    );
  });

  test("does not replay dispatch after a subsequent truncated stream", async () => {
    await withRuntime(
      [() => tools(dispatchCall()), () => stream([frame({ content: "partial" })])],
      async (runtime, requests) => {
        let dispatches = 0;
        const turn = runtime.start(
          input,
          hooks({
            async dispatchRun() {
              dispatches++;
              return { status: "approval_required", approvalId: "approval" };
            },
          }),
        );
        expect(await turn.result.catch((error: unknown) => error)).toMatchObject({
          code: "provider_failed",
          dispatch: { status: "approval_required", approvalId: "approval" },
        });
        expect(requests).toHaveLength(2);
        expect(dispatches).toBe(1);
      },
    );
  });

  test("treats a thrown dispatch callback as an unknown commit and redacts its error", async () => {
    await withRuntime([() => tools(dispatchCall())], async (runtime, requests) => {
      let dispatches = 0;
      const turn = runtime.start(
        input,
        hooks({
          async dispatchRun() {
            dispatches++;
            throw new Error(apiKey);
          },
        }),
      );
      await expect(turn.result).rejects.toThrow("dispatch_failed");
      expect(requests).toHaveLength(1);
      expect(dispatches).toBe(1);
    });
  });

  test("applies steering before executing a tool requested by the superseded response", async () => {
    await withRuntime(
      [
        () =>
          stream(
            [frame({ content: "Preparing" }), frame({ tool_calls: [dispatchCall()] })],
            "tool_calls",
          ),
        () => stream([frame({ content: "No Run requested." })], "stop"),
      ],
      async (runtime, requests) => {
        let dispatches = 0;
        const turn = runtime.start(
          input,
          hooks({
            onEvent(event) {
              if (event.type === "text_delta" && event.delta === "Preparing") {
                expect(turn.steer("Do not create a Run.")).toBe(true);
              }
            },
            async dispatchRun() {
              dispatches++;
              return { status: "rejected" };
            },
          }),
        );
        expect((await turn.result).text).toBe("Preparing\n\nNo Run requested.");
        expect(requests[1]?.messages).toContainEqual({
          role: "user",
          content: "Do not create a Run.",
        });
        expect(dispatches).toBe(0);
      },
    );
  });

  test("rejects executable fields and caps repeated context tool calls", async () => {
    const reply = () =>
      tools(
        toolCall(0, "dispatch_run", { prompt: "Please run this", command: "example" }),
        toolCall(1, "workspace_context", { query: "one" }),
        toolCall(2, "workspace_context", { query: "two" }),
      );
    await withRuntime(Array<Reply>(6).fill(reply), async (runtime, requests) => {
      let reads = 0;
      let dispatches = 0;
      const turn = runtime.start(
        input,
        hooks({
          async workspaceContext() {
            reads++;
            return "context";
          },
          async dispatchRun() {
            dispatches++;
            return { status: "rejected" };
          },
        }),
      );
      await expect(turn.result).rejects.toThrow("budget_exhausted");
      expect(reads).toBe(4);
      expect(dispatches).toBe(0);
      expect(requests).toHaveLength(6);
    });
  });

  test("does not retry a 401 or leak an echoed credential, even in HTTP debug logs", async () => {
    const error = () =>
      Response.json(
        { error: { message: apiKey } },
        { status: 401, headers: { "X-Debug-Fixture": apiKey } },
      );
    const previous = process.env.OPENAI_LOG;
    const debug = spyOn(console, "debug").mockImplementation(() => {});
    const info = spyOn(console, "info").mockImplementation(() => {});
    process.env.OPENAI_LOG = "debug";
    try {
      await withRuntime([error, error], async (runtime, requests) => {
        const result = await runtime
          .start(input, hooks())
          .result.catch((reason: unknown) => reason);
        expect(result).toBeInstanceOf(BotRuntimeError);
        expect(result).toMatchObject({ message: "provider_failed" });
        expect(JSON.stringify(result)).not.toContain(apiKey);
        expect(requests).toHaveLength(1);
        expect(debug.mock.calls.length).toBeGreaterThan(0);
        expect(JSON.stringify([...debug.mock.calls, ...info.mock.calls])).not.toContain(apiKey);
      });
    } finally {
      debug.mockRestore();
      info.mockRestore();
      if (previous === undefined) delete process.env.OPENAI_LOG;
      else process.env.OPENAI_LOG = previous;
    }
  });

  test("aborts an in-flight stream without retrying or dispatching", async () => {
    await withRuntime(
      [() => stream([frame({ content: "partial" })])],
      async (runtime, requests) => {
        const controller = new AbortController();
        const turn = runtime.start(
          { ...input, signal: controller.signal },
          hooks({ onEvent: () => controller.abort(new Error(apiKey)) }),
        );
        await expect(turn.result).rejects.toThrow("aborted");
        expect(turn.steer("Stop")).toBe(false);
        expect(requests).toHaveLength(1);
      },
    );
  });

  test("preserves the maximum-length Bot prompt", async () => {
    await withRuntime(
      [() => stream([frame({ content: "OK" })], "stop")],
      async (runtime, requests) => {
        const prompt = "a".repeat(32_000);
        expect((await runtime.start({ ...input, prompt }, hooks()).result).text).toBe("OK");
        expect(requests[0]?.messages).toContainEqual({ role: "user", content: prompt });
      },
    );
  });

  test("checks optional configuration and rejects a remote insecure endpoint", () => {
    expect(createDefaultBotRuntime({})).toBeUndefined();
    expect(() =>
      createDefaultBotRuntime({ KIPIVO_BOT_BASE_URL: "http://example.test/v1" }),
    ).toThrow("configured key and model");
    expect(() =>
      createDefaultBotRuntime({
        KIPIVO_BOT_API_KEY: apiKey,
        KIPIVO_BOT_MODEL: "fixture-model",
        KIPIVO_BOT_BASE_URL: "http://example.test/v1",
      }),
    ).toThrow("Invalid cloud Bot runtime endpoint.");
  });

  test("uses the injected endpoint transport and requires it for pinned providers", async () => {
    const config = {
      apiKey,
      model: "fixture-model",
      provider: "fixture-provider",
      baseUrl: "https://model.example.test/v1",
      pinned: true,
      async fetch() {
        throw new Error("Unexpected unpinned request");
      },
    };
    expect(() => providerRuntime(config).start(input, hooks())).toThrow(
      "requires an endpoint transport",
    );

    const requests: URL[] = [];
    const runtime = providerRuntime(config, {
      createEndpointFetch(endpoint, signal) {
        expect(signal.aborted).toBe(false);
        return async (url, init) => {
          expect(url.href).toBe(endpoint.href);
          expect(new Headers(init?.headers).get("Authorization")).toBe(`Bearer ${apiKey}`);
          requests.push(url);
          return stream([frame({ content: "fixture response" })], "stop");
        };
      },
    });
    await expect(runtime.start(input, hooks()).result).resolves.toMatchObject({
      text: "fixture response",
    });
    expect(requests.map((url) => url.href)).toEqual([
      "https://model.example.test/v1/chat/completions",
    ]);
  });
});

test("production metering stops a repeated tool loop without executing a third call", async () => {
  const repeatedCall = () => tools(toolCall(0, "workspace_context", { query: "same query" }));
  await withRuntime([repeatedCall, repeatedCall, repeatedCall], async (runtime, requests) => {
    let reads = 0;
    let reserves = 0;
    const turn = runtime.start(
      input,
      hooks({
        async workspaceContext() {
          reads++;
          return "fixture";
        },
        async reserveUsage() {
          reserves++;
          return { async settle() {}, async release() {} };
        },
      }),
    );
    await expect(turn.result).rejects.toMatchObject({ code: "loop_limit_reached" });
    expect(reads).toBe(2);
    expect(reserves).toBe(3);
    expect(requests).toHaveLength(3);
  });
});

test("releases each failed request before retry and releases an interrupted stream", async () => {
  await withRuntime(
    [
      () => new Response(null, { status: 429 }),
      () => new Response(null, { status: 500 }),
      () => stream([frame({ content: "partial" })]),
      () => new Response(null, { status: 400 }),
    ],
    async (runtime, requests) => {
      const calls: string[] = [];
      const eventHooks = hooks({
        async reserveUsage() {
          calls.push("reserve");
          return {
            async settle() {
              calls.push("settle");
            },
            async release() {
              calls.push("release");
            },
          };
        },
      });
      await expect(runtime.start(input, eventHooks).result).rejects.toMatchObject({
        code: "provider_failed",
      });
      expect(calls).toEqual(["reserve", "release", "reserve", "release"]);
      await expect(runtime.start(input, eventHooks).result).rejects.toMatchObject({
        code: "provider_failed",
      });
      expect(calls).toEqual([
        "reserve",
        "release",
        "reserve",
        "release",
        "reserve",
        "release",
        "reserve",
        "release",
      ]);
      expect(requests).toHaveLength(4);
    },
  );
});
