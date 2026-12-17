import { useEffect, useState } from "react";
import { readOnMount } from "../../lib/read-on-mount";
import { Dialog, uiButton, type BadgeTone } from "@kipivo/ui";
import type { ReactNode } from "react";
import { SettingsDialog } from "../settings/settings-dialog";
import { taskClient } from "../tasks/bridge";

export function TaskDialog({
  title,
  close,
  children,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
}) {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
      title={title}
      closeLabel={"关闭" + title}
      width="min(95vw, 920px)"
      className="max-h-[88dvh] rounded-2xl border-line bg-surface p-5 text-left text-ink shadow-2xl sm:p-6"
    >
      <div className="space-y-4 text-xs">{children}</div>
    </Dialog>
  );
}

export const labels: Record<string, string> = {
  start: "首次执行",
  resume: "续跑",
  replay: "重放",
  skipped: "已勾选跳过",
  unavailable: "缺少记录",
  waiting_approval: "等待审批",
  pending: "未执行",
  dispatched: "请求中",
  succeeded: "已保存",
  reused: "已复用",
  failed: "失败",
  blocked: "依赖未满足",
  uncertain: "结果未知",
  cancelled: "已停止",
  queued: "等待中",
  running: "执行中",
  completed: "已结束",
  interrupted: "已中断",
};

export const ghostButton =
  "rounded-md px-2 py-1 text-[11px] font-medium text-secondary transition-colors hover:bg-hover hover:text-ink disabled:opacity-40";

export function stepBadgeTone(state: string, hasArtifact: boolean): BadgeTone {
  if (hasArtifact || state === "succeeded" || state === "reused") return "success";
  if (state === "dispatched" || state === "running") return "warning";
  if (state === "failed" || state === "uncertain") return "danger";
  return "neutral";
}

type ArtifactProps = { id: string; task: string; artifact: string };

export function ArtifactReader({ close, ...props }: ArtifactProps & { close: () => void }) {
  return (
    <SettingsDialog title="已保存的结果" close={close} wide>
      <ArtifactText key={props.artifact} {...props} />
    </SettingsDialog>
  );
}

export function ArtifactText({ id, task, artifact }: ArtifactProps) {
  const [offset, setOffset] = useState(0);
  const [page, setPage] = useState<{ text: string; next: number }>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);

  useEffect(() => {
    return readOnMount(
      (signal) =>
        taskClient.query(
          "artifact",
          {
            conversationId: id,
            taskId: task,
            artifactId: artifact,
            offset,
            limit: 32768,
          },
          signal,
        ),
      (value) => {
        setPage((prev) => ({ text: (prev?.text ?? "") + value.text, next: value.next }));
        setError(false);
        setLoading(false);
      },
      () => {
        setError(true);
        setLoading(false);
      },
    );
  }, [id, task, artifact, offset]);

  return (
    <div className="space-y-3 text-xs">
      {page && (
        <div className="rounded-xl border border-line bg-canvas p-4">
          <p className="wrap-anywhere whitespace-pre-wrap text-sm leading-relaxed text-ink">
            {page.text}
          </p>
        </div>
      )}
      {error ? (
        <p role="alert" className="rounded-xl bg-hover px-3.5 py-2.5 text-accent">
          无法读取或校验结果，请关闭后重试。
        </p>
      ) : loading ? (
        <output className="block py-2 text-secondary">读取中…</output>
      ) : (
        page &&
        page.next > 0 && (
          <button
            type="button"
            className={uiButton.secondary}
            onClick={() => {
              setLoading(true);
              setOffset(page.next);
            }}
          >
            继续读取
          </button>
        )
      )}
    </div>
  );
}
