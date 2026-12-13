import { useMemo } from "react";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";

export type ReplyStop = {
  status: "ready" | "stopping" | "unconfirmed";
  stop: () => Promise<void>;
};

// A retry may reuse the same request ID. Bind the stop attempt to the
// current pending object so late replies cannot affect a newer send.
export function useReplyStop<T extends object>(
  pending: T | undefined,
  cancel: (request: T) => Promise<boolean>,
): ReplyStop {
  const state = useMemo(() => createStore<ReplyStop["status"]>()(() => "ready"), [pending]);
  const status = useStore(state);
  async function stop() {
    if (!pending || state.getState() === "stopping") return;
    state.setState("stopping");
    const confirmed = await cancel(pending).catch(() => false);
    if (!confirmed) state.setState("unconfirmed");
  }
  return { status, stop };
}
