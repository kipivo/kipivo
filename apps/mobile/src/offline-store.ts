import { File } from "expo-file-system";
import { useNetworkState } from "expo-network";
import { useEffect, useMemo, useState } from "react";
import { id } from "@kipivo/protocol";
import { finishDraft, putDraft, type Draft, type DraftQueue } from "./offline-queue";
import { useSession } from "./session";

import { read, scopeFor, write } from "./offline-files";

const emptyDraft: Draft = { title: "", text: "" };
const maxCacheEntries = 24;

export function useConnectionAvailable() {
  const state = useNetworkState();
  return state.isConnected !== false && state.isInternetReachable !== false;
}

export function useOfflineDraft(key: string) {
  const { account, workspaceId } = useSession();
  const dir = useMemo(() => scopeFor(account.id, workspaceId), [account.id, workspaceId]);
  const [draft, setDraft] = useState(
    () => read<DraftQueue>(dir, "drafts.json")?.[key] ?? emptyDraft,
  );
  const [persisted, setPersisted] = useState(draft !== emptyDraft);
  const [failed, setFailed] = useState(false);
  function save(next: Draft) {
    const saved = write(
      dir,
      "drafts.json",
      putDraft(read<DraftQueue>(dir, "drafts.json") ?? {}, key, next),
    );
    setDraft(next);
    setPersisted(saved && !!(next.title || next.text || next.taskId));
    setFailed(!saved);
  }
  function clear(submitted: Draft) {
    const queue = read<DraftQueue>(dir, "drafts.json") ?? {};
    const next = finishDraft(queue, key, submitted);
    if (next === queue) return;
    if (write(dir, "drafts.json", next)) setPersisted(false);
    else setFailed(true);
  }
  return { draft, save, clear, persisted, failed };
}

export function useCachedEvidence<T>(
  type: "run" | "diff" | "task" | "project",
  resourceId: string,
  data: T | undefined,
  allowFallback: boolean,
) {
  const { account, workspaceId } = useSession();
  const dir = useMemo(() => scopeFor(account.id, workspaceId), [account.id, workspaceId]);
  const name = `${type}-${id.parse(resourceId)}.json`;
  const persisted = useMemo(() => read<{ data: T }>(dir, name)?.data, [dir, name]);
  useEffect(() => {
    if (data === undefined || !write(dir, name, { data })) return;
    try {
      dir
        .list()
        .filter(
          (entry): entry is File =>
            entry instanceof File && /^(task|diff|run|project)-/.test(entry.name),
        )
        .sort((a, b) => (b.modificationTime ?? 0) - (a.modificationTime ?? 0))
        .slice(maxCacheEntries)
        .forEach((file) => file.delete());
    } catch {
      // Eviction failures do not prevent reading current evidence.
    }
  }, [data, dir, name]);
  return data ?? (allowFallback ? persisted : undefined);
}
