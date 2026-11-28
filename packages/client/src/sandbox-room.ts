import { browserInput, type BrowserInput, type RpcOutput } from "@kipivo/protocol";
import { useEffect, useRef, useState } from "react";
import type { KipivoRpc } from "./transport";

export type SandboxFrame = RpcOutput["sandbox"]["observe"];
type Lease = RpcOutput["sandbox"]["takeover"];
type LeaseIssue = "conflict" | "expired" | "closed";

export const sandboxKeys = [
  "Enter",
  "Tab",
  "Escape",
  "Backspace",
  "Delete",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "Space",
] as const satisfies readonly Extract<BrowserInput, { type: "key" }>["key"][];

export function framePosition(
  frame: SandboxFrame,
  x: number,
  y: number,
  width: number,
  height: number,
) {
  return {
    x: Math.max(0, Math.min(frame.width - 1, Math.floor((x * frame.width) / width))),
    y: Math.max(0, Math.min(frame.height - 1, Math.floor((y * frame.height) / height))),
  };
}

export function sandboxFrameUri(frame: SandboxFrame) {
  return `data:image/jpeg;base64,${frame.image}`;
}

function rpcErrorCode(error: unknown) {
  return typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
}

function accessEnded(code: unknown) {
  return code === "UNAUTHORIZED" || code === "FORBIDDEN" || code === "NOT_FOUND";
}

export function useSandboxRoom({
  rpc,
  approvalId,
  approvalExpiresAt,
  active,
  makeLeaseId,
}: {
  rpc: KipivoRpc;
  approvalId: string;
  approvalExpiresAt: string | null;
  active: boolean;
  makeLeaseId: () => string;
}) {
  const [frame, setFrame] = useState<SandboxFrame>();
  const [screenError, setScreenError] = useState<unknown>();
  const [error, setError] = useState<unknown>();
  const [lease, setLeaseState] = useState<Lease>();
  const [issue, setIssue] = useState<LeaseIssue>();
  const [clock, setClock] = useState(Date.now);
  const [busy, setBusy] = useState(false);
  const current = useRef<Lease>(undefined);
  const operating = useRef(false);
  const approvalDeadline = approvalExpiresAt ? Date.parse(approvalExpiresAt) : Infinity;
  const expired = approvalDeadline <= clock;
  const observing = active && !expired && issue !== "closed";
  const live = useRef(false);

  function setLease(value: Lease | undefined) {
    current.current = value;
    setLeaseState(value);
  }

  useEffect(() => {
    if (!observing) return;
    live.current = true;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function refresh() {
      try {
        const next = await rpc.sandbox.observe({ approvalId }, { signal: controller.signal });
        if (!controller.signal.aborted) {
          setFrame(next);
          setScreenError(undefined);
        }
      } catch (failure) {
        if (!controller.signal.aborted) {
          setFrame(undefined);
          setScreenError(failure);
          const code = rpcErrorCode(failure);
          if (code === "CONFLICT" || accessEnded(code)) setIssue("closed");
        }
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(() => void refresh(), 1500);
      }
    }
    void refresh();
    return () => {
      live.current = false;
      controller.abort();
      clearTimeout(timer);
    };
  }, [rpc, approvalId, observing]);

  useEffect(() => {
    if (!observing) setFrame(undefined);
  }, [observing]);

  useEffect(() => {
    if (expired) return;
    const leaseDeadline = lease ? Date.parse(lease.expiresAt) : Infinity;
    const deadline = Math.min(approvalDeadline, leaseDeadline);
    if (!Number.isFinite(deadline)) return;
    const timer = setTimeout(
      () => {
        const now = Date.now();
        setClock(now);
        const held = current.current;
        if (held && Date.parse(held.expiresAt) <= now) {
          setLease(undefined);
          setIssue("expired");
        }
      },
      Math.max(0, deadline - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [expired, approvalDeadline, lease]);

  async function perform(action: "takeover" | "renew" | "release" | "input", input?: BrowserInput) {
    const held = current.current;
    if (operating.current || !live.current || approvalDeadline <= Date.now()) return false;
    if (action === "takeover" ? held : !held || Date.parse(held.expiresAt) <= Date.now())
      return false;
    operating.current = true;
    setBusy(true);
    setError(undefined);
    try {
      const leaseId = held?.leaseId ?? makeLeaseId();
      if (action === "release") {
        await rpc.sandbox.release({ approvalId, leaseId });
        setLease(undefined);
      } else if (action === "input") {
        if (!input || !browserInput.safeParse(input).success) return false;
        await rpc.sandbox.input({ approvalId, leaseId, input });
      } else {
        const next = await rpc.sandbox[action]({ approvalId, leaseId });
        setLease(next);
        setIssue(undefined);
      }
      return true;
    } catch (failure) {
      setError(failure);
      const code = rpcErrorCode(failure);
      if (accessEnded(code)) {
        setLease(undefined);
        setIssue("closed");
      } else if (code === "CONFLICT") {
        setLease(undefined);
        setIssue(held ? "expired" : "conflict");
      }
      return false;
    } finally {
      operating.current = false;
      setBusy(false);
    }
  }

  return {
    frame: observing ? frame : undefined,
    screenError: observing ? screenError : undefined,
    error,
    lease: observing ? lease : undefined,
    busy,
    issue: expired ? ("closed" as const) : issue,
    canTakeover: observing && !!frame && !lease && !busy,
    canControl: observing && !!frame && !!lease && !busy,
    canManageLease: observing && !!lease && !busy,
    takeOver: () => perform("takeover"),
    renew: () => perform("renew"),
    release: () => perform("release"),
    send: (input: BrowserInput) => perform("input", input),
  };
}
