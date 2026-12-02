import { useLocale } from "@kipivo/i18n";
import * as messages from "@kipivo/i18n/messages";
import { m, easeOut, useReducedMotion } from "@kipivo/ui/motion";
import { supportsRunInput, type RpcOutput } from "@kipivo/protocol";
import { Button, Textarea, useToast } from "@kipivo/ui";
import { useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { actionErrorMessage } from "@kipivo/i18n/errors";
import { useHost } from "../host";
import { useConsole } from "./context";

type Run = RpcOutput["runs"]["get"];
export function RunControls({ workspaceId, run }: { workspaceId: string; run?: Run }) {
  return (
    run && (
      <>
        {run.status === "running" && <RunInputForm workspaceId={workspaceId} run={run} />}
        <OpenWorktree run={run} />
      </>
    )
  );
}

function RunInputForm({ workspaceId, run }: { workspaceId: string; run: Run }) {
  const { client } = useConsole();
  const { locale, t } = useLocale();
  const toast = useToast();
  const reduced = useReducedMotion();
  const id = useId();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const runners = useQuery(client.queries.runners(workspaceId));
  const capability = runners.data?.find((item) => item.id === run.runnerId)?.capabilities;
  const steer = supportsRunInput(capability, run.executor, "steer");
  const queue = supportsRunInput(capability, run.executor, "queue");
  if (!steer && !queue) return null;
  async function send(kind: "steer" | "queue") {
    const message = text.trim();
    if (!message || busy) return;
    setBusy(true);
    try {
      await (kind === "steer" ? client.rpc.runs.steer : client.rpc.runs.queueFollowUp)({
        runId: run.id,
        message,
      });
      setText("");
      toast({
        title: t(kind === "steer" ? messages.runFlowSteerSent : messages.runFlowQueueSent),
      });
    } catch (error) {
      toast({
        kind: "error",
        title: t(messages.runFlowInputFailed),
        description: actionErrorMessage(error, locale),
      });
    } finally {
      setBusy(false);
    }
  }
  return (
    <m.div
      initial={reduced ? false : { opacity: 0.65, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.16, ease: easeOut }}
      className="grid min-w-0 gap-2 rounded-panel border border-info/25 bg-info-soft/45 p-3 sm:p-4"
    >
      <label htmlFor={id} className="text-sm font-medium">
        {t(messages.runFlowInput)}
      </label>
      <Textarea
        id={id}
        value={text}
        disabled={busy}
        maxLength={4096}
        rows={2}
        onChange={(event) => setText(event.target.value)}
      />
      <div className="flex flex-wrap gap-2">
        {steer && (
          <Button
            size="sm"
            variant="primary"
            disabled={busy || !text.trim()}
            onClick={() => void send("steer")}
          >
            {t(messages.runFlowSteer)}
          </Button>
        )}
        {queue && (
          <Button size="sm" disabled={busy || !text.trim()} onClick={() => void send("queue")}>
            {t(messages.runFlowQueue)}
          </Button>
        )}
      </div>
    </m.div>
  );
}

export function OpenWorktree({
  run,
  compact = false,
}: {
  run: Pick<Run, "id" | "status"> &
    Partial<Pick<Run, "projectId" | "checkpointRestoreBranch" | "branch" | "deliveryMode">>;
  compact?: boolean;
}) {
  const { openLocalPath } = useHost();
  const { t } = useLocale();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const branch =
    run.checkpointRestoreBranch ??
    (run.status === "running" ||
    run.status === "awaiting_review" ||
    run.deliveryMode === "keep_branch"
      ? run.branch
      : null);
  if (!openLocalPath || !run.projectId || !branch) return null;
  const projectId = run.projectId;
  return (
    <Button
      size="sm"
      className="w-fit"
      variant={compact ? "ghost" : "secondary"}
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        try {
          await openLocalPath({ projectId, runId: run.id, branch });
        } catch {
          toast({ kind: "error", title: t(messages.runFlowOpenFailed) });
        } finally {
          setBusy(false);
        }
      }}
    >
      {t(messages.runFlowOpenWorktree)}
    </Button>
  );
}
