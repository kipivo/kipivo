import { useState } from "react";
import { taskClient } from "../tasks/bridge";
import { useTaskRead } from "./useTaskRead";

type Selection = { taskId: string; runId: string };

// Use the conversation's reconciled cursor, including its final snapshot. The
// owner resolves the selection and its history page together in one read.
export function useTaskDetail(id: string, revision: number, active: boolean, cursor: number) {
  const [pages, setPages] = useState<string[]>([""]);
  const [selection, setSelection] = useState<Selection>();
  const query = { conversationId: id, before: pages.at(-1) ?? "", limit: 20, ...selection };
  const { value, error, refresh } = useTaskRead(
    JSON.stringify([query, revision]),
    (signal) => taskClient.query("history", query, signal),
    active ? cursor : -1,
  );

  function turn(next?: string) {
    setPages((p) => (next ? [...p, next] : p.slice(0, -1)));
    setSelection(undefined);
  }

  return {
    page: value?.page,
    current: value?.page.items.find((row) => row.taskId === value.selectedId),
    detail: value?.detail,
    select: (taskId: string, runId = "") => setSelection({ taskId, runId }),
    error,
    turn,
    hasPrevious: pages.length > 1,
    refresh: () => {
      // Recover from a pinned attempt that moved off the page.
      if (error && selection) setSelection(undefined);
      else refresh();
    },
  };
}
