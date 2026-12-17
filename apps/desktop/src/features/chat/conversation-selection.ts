import { formatAppError } from "../../lib/app-error";
import type { ConversationSnapshot } from "./types";

type Snapshot = ConversationSnapshot | null;

// Revisions belong to a conversation, cursors to a run. A terminal snapshot
// has no active run and resets its cursor to zero.
export function reconcileSnapshot(
  current: Snapshot,
  next: ConversationSnapshot,
  sourceRun?: string,
) {
  if (
    !current ||
    current.id !== next.id ||
    (sourceRun && current.activeRun?.id !== sourceRun) ||
    current.selectionRevision > next.selectionRevision ||
    (current.activeRun &&
      current.activeRun.id === next.activeRun?.id &&
      current.cursorSeq > next.cursorSeq)
  )
    return current;
  return next;
}

// One instance per mounted workspace. Each successful navigation replaces
// the owner, including a second visit to the same ID. Commands may still settle
// their receipts and drafts, but only the owner may change the visible view.
export function createConversationSelection(
  setBusy: (value: boolean) => void,
  setError: (message: string | null) => void,
  setSnapshot: (value: Snapshot | ((current: Snapshot) => Snapshot)) => void,
) {
  let mounted = true;
  let owner = { id: null as string | null, pending: 0 };
  let opening: object | null = null;

  function watch() {
    const origin = owner;
    const current = () => mounted && origin === owner;
    return {
      current,
      report(message: string) {
        if (current()) setError(message);
      },
      apply(next: ConversationSnapshot, sourceRun?: string) {
        if (current()) setSnapshot((prev) => reconcileSnapshot(prev, next, sourceRun));
      },
    };
  }

  async function run<T>(fallback: string, command: (view: ReturnType<typeof watch>) => Promise<T>) {
    if (!mounted) return;
    const origin = owner;
    const view = watch();
    origin.pending++;
    setBusy(true);
    setError(null);
    try {
      return await command(view);
    } catch (error) {
      view.report(formatAppError(error, fallback));
    } finally {
      origin.pending--;
      if (view.current() && !origin.pending && !opening) setBusy(false);
    }
  }

  // An unsuccessful open leaves the previous conversation active. Keep its
  // pending operations until another view actually replaces it.
  async function navigate<T>(
    fallback: string,
    load: (view: { current: () => boolean }) => Promise<T>,
  ) {
    if (!mounted) return;
    const request = {};
    opening = request;
    const current = () => mounted && opening === request;
    setBusy(true);
    setError(null);
    try {
      return await load({ current });
    } catch (error) {
      if (current()) setError(formatAppError(error, fallback));
    } finally {
      if (current()) {
        opening = null;
        setBusy(owner.pending > 0);
      }
    }
  }

  return {
    watch,
    run,
    navigate,
    live: () => mounted,
    selectedId: () => owner.id,
    mount() {
      mounted = true;
      return () => {
        mounted = false;
        opening = null;
        owner = { id: null, pending: 0 };
      };
    },
    select(snapshot: Snapshot, keepOpening = false) {
      if (!mounted) return;
      if (!keepOpening) opening = null;
      owner = { id: snapshot?.id ?? null, pending: 0 };
      setSnapshot(snapshot);
      setBusy(!!opening);
      setError(null);
    },
  };
}

export type ConversationSelection = ReturnType<typeof createConversationSelection>;
