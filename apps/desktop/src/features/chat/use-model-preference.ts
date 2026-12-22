import { useEffect, useEffectEvent, useState, type RefObject } from "react";
import {
  loadModel,
  restoreModel,
  type ChatAccess,
  type ChatModel,
  type ModelSelection,
} from "../../lib/agent.js";
import { isDesktop } from "../../lib/runtime.js";

// A slow catalog must never switch the model underneath an active draft or turn.
export function useModelPreference(input: {
  owner: string | null;
  chosen: ModelSelection | null;
  blocked: boolean;
  busy: boolean;
  access: ChatAccess;
  models: ChatModel[];
  draftRevision: RefObject<number>;
  isGateBusy: () => boolean;
  apply: (selection: ModelSelection) => void;
}) {
  const { owner, chosen, blocked, busy, access, models, draftRevision, isGateBusy, apply } = input;
  const [preferred, setPreferred] = useState<Awaited<ReturnType<typeof loadModel>>>(null);

  useEffect(() => {
    if (!isDesktop || !owner) return;
    let active = true;
    void loadModel(owner).then((saved) => {
      if (active) setPreferred(saved);
    });
    return () => {
      active = false;
    };
  }, [owner]);

  const restore = useEffectEvent((next: ModelSelection) => {
    if (isGateBusy() || draftRevision.current || access !== "readOnly") return;
    apply(next);
  });

  useEffect(() => {
    if (!preferred || chosen || blocked || busy) return;
    const next = restoreModel(preferred, models);
    if (next) {
      setPreferred(null);
      restore(next);
    }
  }, [preferred, chosen, blocked, busy, models]);
}
