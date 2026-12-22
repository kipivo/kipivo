import {
  client,
  methods,
  PROTOCOL_VERSION,
  RequestError,
  type AnyMessage,
} from "@agentclientprotocol/sdk";
import { decodeMessage } from "./acp-messages.js";
import {
  cancelGrace,
  interactiveProvider,
  maxReplyLength,
  openInteractive,
  promptTimeout,
  startTimeout,
} from "./interactive.js";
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
    | { steps: ReturnType<typeof activity>; receive: Receive; answered: boolean; length: number }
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
      current.length += text.length;
      if (current.length > maxReplyLength) return disconnect("EVENT_TOO_LARGE");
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
    if (child.failure) throw "ACP_DISCONNECTED";
    let timer = setTimeout(() => disconnect("ACP_TIMEOUT"), startTimeout);
    let cancelling = false;
    const turn = { steps: activity(onEvent), receive: onEvent, answered: false, length: 0 };

    async function run() {
      if (!sessionId) {
        const cwd = await started;
        if (child.failure || !cwd) throw child.failure ?? "ACP_FAILED";
        const init = await agent.request(methods.agent.initialize, {
          protocolVersion: PROTOCOL_VERSION,
          clientCapabilities: {},
        });
        if (init.protocolVersion !== PROTOCOL_VERSION) throw "ACP_FAILED";
        const session = await agent.request(methods.agent.session.new, {
          cwd,
          mcpServers: [],
        });
        if (!session.sessionId) throw "ACP_FAILED";
        sessionId = session.sessionId;
      }
      clearTimeout(timer);
      timer = setTimeout(() => disconnect("ACP_TIMEOUT"), promptTimeout);
      current = turn;
      const result = await agent.request(methods.agent.session.prompt, {
        sessionId,
        prompt: [{ type: "text", text: prompt }],
      });
      if (child.failure) throw child.failure;
      if (result.stopReason === "cancelled") throw "STOPPED";
      if (result.stopReason !== "end_turn" || !turn.answered) throw "REPLY_INCOMPLETE";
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
        clearTimeout(timer);
        current = undefined;
      });

    async function stop() {
      if (cancelling || child.failure) return false;
      cancelling = true;
      if (!sessionId || current !== turn) {
        disconnect("STOPPED");
      } else {
        clearTimeout(timer);
        timer = setTimeout(() => disconnect("STOPPED"), cancelGrace);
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
