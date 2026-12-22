import {
  client,
  methods,
  PROTOCOL_VERSION,
  RequestError,
  type AnyMessage,
} from "@agentclientprotocol/sdk";
import { decodeMessage } from "./acp-messages.js";
import { fail } from "./errors.js";
import { createTurnLifecycle, interactiveProvider, openInteractive } from "./interactive.js";
import type { Provider, Receive } from "./session.js";
import { activity } from "./steps.js";
import type { Transport } from "./transport.js";

function connect(transport: Transport) {
  let incoming!: ReadableStreamDefaultController<AnyMessage>;
  const readable = new ReadableStream<AnyMessage>({
    start(controller) {
      incoming = controller;
    },
  });
  let sessionId: string | undefined;
  let current:
    | {
        steps: ReturnType<typeof activity>;
        receive: Receive;
        answered: boolean;
        lifecycle: ReturnType<typeof createTurnLifecycle>;
      }
    | undefined;

  const connection = client({ name: "Kipivo" })
    .onRequest("*", ({ method }) => {
      if (method === methods.client.session.requestPermission)
        return { outcome: { outcome: "cancelled" } };
      throw RequestError.methodNotFound("Unsupported");
    })
    .onNotification(methods.client.session.update, ({ params }) => {
      if (!current || params.sessionId !== sessionId || child.failure) return;
      const { update } = params;
      if (update.sessionUpdate !== "agent_message_chunk" || update.content.type !== "text") return;
      const { text } = update.content;
      if (!current.lifecycle.addSize(text.length)) return disconnect("EVENT_TOO_LARGE");
      if (text.trim()) current.answered = true;
      if (text) current.receive({ type: "delta", text });
    })
    .connect({
      readable,
      writable: new WritableStream<AnyMessage>({
        write: (message) => child.write(JSON.stringify(message)),
      }),
    });
  const { agent } = connection;
  const child = openInteractive(
    transport,
    { kind: "external" },
    {
      line(line) {
        const message = decodeMessage(line, current ? sessionId : undefined, current?.steps.acp);
        if (message) incoming.enqueue(message);
      },
      closed: () => connection.close(),
    },
  );
  const { started, disconnect, close } = child;
  void connection.closed.then(() => disconnect("ACP_FAILED"));

  const send: Provider["send"] = (prompt, onEvent) => {
    if (child.failure) fail("ACP_DISCONNECTED");
    const lifecycle = createTurnLifecycle(
      () => disconnect("ACP_TIMEOUT"),
      () => disconnect("STOPPED"),
    );
    let cancelling = false;
    const turn = { steps: activity(onEvent), receive: onEvent, answered: false, lifecycle };

    async function run() {
      if (!sessionId) {
        const cwd = await started;
        if (child.failure || !cwd) throw child.failure ?? "ACP_FAILED";
        const init = await agent.request(methods.agent.initialize, {
          protocolVersion: PROTOCOL_VERSION,
          clientCapabilities: {},
        });
        if (init.protocolVersion !== PROTOCOL_VERSION) fail("ACP_FAILED");
        const session = await agent.request(methods.agent.session.new, {
          cwd,
          mcpServers: [],
        });
        if (!session.sessionId) fail("ACP_FAILED");
        sessionId = session.sessionId;
      }
      lifecycle.armPrompt();
      current = turn;
      const result = await agent.request(methods.agent.session.prompt, {
        sessionId,
        prompt: [{ type: "text", text: prompt }],
      });
      if (child.failure) throw child.failure;
      if (result.stopReason === "cancelled") fail("STOPPED");
      if (result.stopReason !== "end_turn" || !turn.answered) fail("REPLY_INCOMPLETE");
    }

    const finished = run()
      .catch(async (reason: unknown) => {
        // Acknowledged cancellation leaves an ACP session ready for a follow-up.
        if (!child.failure && (reason === "STOPPED" || reason === "REPLY_INCOMPLETE")) throw reason;
        disconnect("ACP_FAILED");
        await close().catch(() => {});
        throw child.failure;
      })
      .finally(() => {
        lifecycle.clear();
        current = undefined;
      });

    async function stop() {
      if (cancelling || child.failure) return false;
      cancelling = true;
      if (!sessionId || current !== turn) {
        disconnect("STOPPED");
      } else {
        lifecycle.armCancel();
        try {
          await agent.notify(methods.agent.session.cancel, { sessionId });
        } catch {
          if (current === turn) disconnect("STOPPED");
        }
      }
      return true;
    }
    return { finished, stop };
  };

  return { send, close };
}

export function createAcp(transport: Transport): Provider {
  return interactiveProvider(() => connect(transport));
}
