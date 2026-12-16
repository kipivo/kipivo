import { useEffect, useState } from "react";
import type { TaskDetail, TaskPage } from "../../mygo.gen";
import { formatAppError } from "../../lib/app-error";
import { taskClient } from "./bridge";

type Selection = { taskId: string; runId: string };

// Reuse the conversation subscription's reconciled cursor, including its final
// snapshot after a missed wakeup. Historical attempts never change their steps.
export function useTaskDetail(id: string, revision: number, active: boolean, cursor: number) {
  const [pages, setPages] = useState<string[]>([""]);
  const [page, setPage] = useState<TaskPage>();
  const [selection, setSelection] = useState<Selection>();
  const [result, setDetail] = useState<{ task: string; detail: TaskDetail }>();
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const before = pages.at(-1) ?? "";
  const current = page?.items.find((h) => h.taskId === selection?.taskId) ?? page?.items[0];
  const task = current?.taskId;
  const run = task === selection?.taskId ? (selection?.runId ?? "") : "";
  const wake = active ? cursor : -1;
  useEffect(() => {
    let live = true;
    void taskClient
      .listTasks(id, before, 20)
      .then((value) => {
        if (live) setPage(value);
      })
      .catch((e) => {
        if (live) setError(formatAppError(e, "无法读取执行记录，请确认后台服务与桌面版本一致。"));
      });
    return () => {
      live = false;
    };
  }, [id, before, wake, revision, retry]);
  const update = run ? -1 : wake;
  useEffect(() => {
    if (!task) return;
    let live = true;
    void taskClient
      .getTask(id, task, run)
      .then((value) => {
        if (live) setDetail({ task, detail: value });
      })
      .catch((e) => {
        if (live) setError(formatAppError(e, "无法打开这次执行记录。"));
      });
    return () => {
      live = false;
    };
  }, [id, task, run, revision, update, retry]);
  function select(taskId: string, runId = "") {
    setError("");
    setDetail(undefined);
    setSelection({ taskId, runId });
    setRetry((n) => n + 1);
  }
  function turn(next?: string) {
    setPages((p) => (next ? [...p, next] : p.slice(0, -1)));
    setSelection(undefined);
    setDetail(undefined);
    setPage(undefined);
    setError("");
  }
  return {
    page,
    current,
    detail: result?.task === task ? result?.detail : undefined,
    select,
    error,
    turn,
    hasPrevious: pages.length > 1,
    refresh: () => {
      setError("");
      setRetry((n) => n + 1);
    },
  };
}
