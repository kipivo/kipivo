import { m, easeOut } from "@kipivo/ui/motion";
import { supportsRunInput, type RpcOutput } from "@kipivo/protocol";
import { Button, Textarea, useToast } from "@kipivo/ui";
import { useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { actionErrorMessage } from "@kipivo/i18n/errors";
import { useHost } from "../host";
import { useMessages } from "../shared";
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
  const { t, locale } = useMessages();
  const toast = useToast();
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
      toast({ title: t(kind === "steer" ? "runFlow.steerSent" : "runFlow.queueSent") });
    } catch (error) {
      toast({
        kind: "error",
        title: t("runFlow.inputFailed"),
        description: actionErrorMessage(error, locale),
      });
    } finally {
      setBusy(false);
    }
  }
  return (
    <m.div
      initial={false}
      animate={{ opacity: 1, transform: "translateY(0px)" }}
      transition={{ duration: 0.16, ease: easeOut }}
      className="grid min-w-0 gap-2 rounded-panel border border-warning/25 bg-warning-soft/45 p-3 motion-safe:transition-[translate] motion-safe:duration-180 motion-safe:starting:translate-y-1"
    >
      <label htmlFor={id} className="text-sm font-medium">
        {t("runFlow.input")}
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
            {t("runFlow.steer")}
          </Button>
        )}
        {queue && (
          <Button size="sm" disabled={busy || !text.trim()} onClick={() => void send("queue")}>
            {t("runFlow.queue")}
          </Button>
        )}
      </div>
    </m.div>
  );
}

function OpenWorktree({ run }: { run: Run }) {
  const { openLocalPath } = useHost();
  const { t } = useMessages();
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
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        try {
          await openLocalPath({ projectId, runId: run.id, branch });
        } catch {
          toast({ kind: "error", title: t("runFlow.openFailed") });
        } finally {
          setBusy(false);
        }
      }}
    >
      {t("runFlow.openWorktree")}
    </Button>
  );
}
