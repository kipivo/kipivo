import * as m from "@kipivo/i18n/messages";
import { useRunners } from "@kipivo/client/react";
import { actionErrorMessage } from "@kipivo/i18n/errors";
import { useLocale } from "@kipivo/i18n";
import { supportsRunInput, type RpcOutput } from "@kipivo/protocol";
import { useState } from "react";
import { useSession } from "./session";
import { Action, Body, Field, Section } from "./ui";

export function RunInput({ run }: { run: RpcOutput["runs"]["get"] }) {
  const { client, workspaceId } = useSession();
  const { locale, t } = useLocale();
  const runners = useRunners(client, workspaceId);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ text: string; failed?: boolean }>();
  const caps = runners.data?.find(({ id }) => id === run.runnerId)?.capabilities;
  const steer = supportsRunInput(caps, run.executor, "steer");
  const queue = supportsRunInput(caps, run.executor, "queue");
  if (!steer && !queue) return null;
  async function submit(kind: "steer" | "queue") {
    const message = text.trim();
    if (!message || busy) return;
    setBusy(true);
    setStatus(undefined);
    try {
      await (kind === "steer" ? client.rpc.runs.steer : client.rpc.runs.queueFollowUp)({
        runId: run.id,
        message,
      });
      setText("");
      setStatus({
        text: t(kind === "steer" ? m.runFlowSteerSent : m.runFlowQueueSent),
      });
    } catch (error) {
      setStatus({ text: actionErrorMessage(error, locale), failed: true });
    } finally {
      setBusy(false);
    }
  }
  return (
    <Section>
      <Field
        label={t(m.runFlowInput)}
        value={text}
        onChangeText={setText}
        editable={!busy}
        maxLength={4096}
        multiline
      />
      {steer && (
        <Action
          label={t(m.runFlowSteer)}
          disabled={busy || !text.trim()}
          onPress={() => void submit("steer")}
        />
      )}
      {queue && (
        <Action
          kind="secondary"
          label={t(m.runFlowQueue)}
          disabled={busy || !text.trim()}
          onPress={() => void submit("queue")}
        />
      )}
      {status && <Body tone={status.failed ? "danger" : "muted"}>{status.text}</Body>}
    </Section>
  );
}
