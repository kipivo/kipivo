import { useState, useRef, useEffect, useCallback } from "react";
import { Desktop, type State } from "../bindings.gen.js";
import { errorKey } from "../i18n/index.js";
import { hasOpenDialog } from "./hotkeys.js";
import { usePreferences } from "./use-preferences.js";

type RequestOptions = {
  background?: boolean;
  onFailure?: (key: ReturnType<typeof errorKey>) => void;
};

// One gate for mutations, polling and revision recovery. Cancellation must
// reach the native login flow even when its current poll holds the gate.
export function useDesktopSession() {
  const [state, setState] = useState<State>();
  const preferences = usePreferences(state?.settings);
  const { locale } = preferences;
  const [shellEpoch, resetShells] = useState(0);
  const [failure, fail] = useState<ReturnType<typeof errorKey>>();
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const reopen = useCallback(async () => {
    setState(await Desktop.open());
    resetShells((epoch) => epoch + 1);
  }, []);
  const load = useCallback(async () => {
    if (lock.current) return;
    lock.current = true;
    fail(undefined);
    try {
      await reopen();
    } catch (e) {
      fail(errorKey(e));
    } finally {
      lock.current = false;
    }
  }, [reopen]);
  useEffect(() => {
    void load();
  }, [load]);
  const request = useCallback(
    async <T>(
      operation: (s: State) => Promise<T>,
      options?: RequestOptions,
    ): Promise<T | false> => {
      if (!state || lock.current) return false;
      fail(undefined);
      lock.current = true;
      if (!options?.background) setBusy(true);
      try {
        return await operation(state);
      } catch (e) {
        const key = errorKey(e);
        if (key === "PROJECT_UNAVAILABLE" || key === "SESSION_CHANGED") {
          try {
            await reopen();
          } catch (reason) {
            setState(undefined);
            fail(errorKey(reason));
            return false;
          }
        }
        // A panel that owns recovery also owns the error message.
        if (options?.onFailure) options.onFailure(key);
        else fail(key);
        return false;
      } finally {
        lock.current = false;
        if (!options?.background) setBusy(false);
      }
    },
    [state, reopen],
  );
  const action = useCallback(
    (
      operation: (s: State) => Promise<State>,
      change?: (s: State) => void,
      onFailure?: RequestOptions["onFailure"],
    ) =>
      request(
        async (s) => {
          const result = await operation(s);
          setState(result);
          change?.(result);
          return true;
        },
        onFailure ? { onFailure } : undefined,
      ),
    [request],
  );
  // Discovery is a read. A slow PATH entry must not gate closing settings,
  // switching panels or a newer scan after a program was changed.
  const scan = useRef(0);
  const revision = state?.revision;
  const epoch = state?.account.epoch;
  const localTools = useCallback(async () => {
    if (revision === undefined) return false;
    const ticket = ++scan.current;
    const tools = await Desktop.localTools(revision).catch(() => undefined);
    if (!tools || ticket !== scan.current) return false;
    const program = (source: string) =>
      tools.find((tool) => tool.source === source && tool.enabled)?.program ?? "";
    const codex = program("codex"),
      pi = program("pi"),
      external = program("acp");
    setState((previous) => {
      if (
        !previous ||
        previous.revision !== revision ||
        previous.account.epoch !== epoch ||
        ((previous.codex ?? "") === codex &&
          (previous.pi ?? "") === pi &&
          (previous.external ?? "") === external)
      )
        return previous;
      return { ...previous, codex, pi, external };
    });
    return tools;
  }, [revision, epoch]);
  const account = useCallback(
    (kind: string) => action((s) => Desktop.account(s.revision, kind, locale)),
    [action, locale],
  );
  async function cancelLogin() {
    if (!state?.account.code) return;
    try {
      await Desktop.cancelLogin(state.account.code);
    } catch (e) {
      fail(errorKey(e));
      return;
    }
    await account("cancel");
  }
  useEffect(() => {
    if (!state?.account.code || busy) return;
    const timer = setTimeout(
      () => void account("poll"),
      Math.max(50, state.account.next - Date.now() + 25),
    );
    return () => clearTimeout(timer);
  }, [state?.account.code, state?.account.next, busy, account]);
  const lastCheck = useRef(Date.now());
  useEffect(() => {
    if (!state || state.account.code || state.account.status === "setup" || busy) return;
    const refresh = () => {
      if (hasOpenDialog()) return;
      if (state.account.origin && Date.now() - lastCheck.current >= 30000) {
        lastCheck.current = Date.now();
        void account("refresh");
      } else if (
        state.account.status !== "offline" &&
        (state.codex || state.pi || state.external)
      ) {
        void localTools();
      }
    };
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [state, busy, account, localTools]);

  return {
    state,
    preferences,
    shellEpoch,
    resetShells,
    fail,
    failure,
    busy,
    load,
    action,
    request,
    localTools,
    account,
    cancelLogin,
    locked: () => lock.current,
  };
}

export type DesktopSession = ReturnType<typeof useDesktopSession>;
export type WorkspaceSession = DesktopSession & { state: State };
