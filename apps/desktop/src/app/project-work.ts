import { useLayoutEffect, useRef, useState } from "react";
import type { State } from "../bindings.gen.js";

type Scope = { epoch: number; projectId: string; history: boolean };

export function projectPrefix(epoch: number, projectId: string) {
  return JSON.stringify([epoch, projectId]) + "\n";
}

// The native host confirms leaving a private project. Deleting saved history,
// cancelling the picker or temporarily losing the folder grants no such consent.
export function retainWork<T>(records: Map<string, T>, previous: Scope, next: Scope) {
  if (!records.size) return records;
  if (previous.epoch !== next.epoch) return new Map<string, T>();
  if (
    previous.history ||
    !previous.projectId ||
    !next.projectId ||
    previous.projectId === next.projectId
  )
    return records;
  const prefix = projectPrefix(previous.epoch, previous.projectId);
  return new Map([...records].filter(([key]) => !key.startsWith(prefix)));
}

type Usage = { count: number; units: number };

// Budget the text carried between projects as UTF-16, including original file
// contents needed for conflict checks. Never evict an older unsaved record.
export function withinWorkLimit(drafts: Usage, edits: Usage) {
  return drafts.count + edits.count <= 256 && (drafts.units + edits.units) * 2 <= 32 * 1024 * 1024;
}

export function useProjectWork<T>(state: State | undefined, textUnits: (record: T) => number) {
  const [records, setRecords] = useState(() => new Map<string, T>());
  const previous = useRef<Scope>(undefined);
  const epoch = state?.account.epoch;
  const projectId = state?.projectId ?? "";
  const history = state?.history ?? false;
  useLayoutEffect(() => {
    if (epoch === undefined) return;
    const from = previous.current;
    const next = { epoch, projectId, history };
    previous.current = next;
    if (from) setRecords((old) => retainWork(old, from, next));
  }, [epoch, projectId, history]);
  return {
    prefix: epoch === undefined ? "" : projectPrefix(epoch, projectId),
    records,
    setRecords,
    usage: (): Usage => {
      let units = 0;
      for (const [key, value] of records) units += key.length + textUnits(value);
      return { count: records.size, units };
    },
  };
}
