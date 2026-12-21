import { deviceClient, type Viewer } from "./device.ts";
import type { credentials } from "./storage.ts";

type Active =
  | { state: "signedOut" }
  | { state: "offline"; keepWorkspace?: true }
  | (Extract<Viewer, { state: "signedIn" }> & { temporary: boolean });

export type AccountStatus =
  | Active
  | { state: "pending"; code: string; url: string; retryMs: number; retrying: boolean };

interface Pending {
  code: string;
  deviceCode: string;
  store: typeof credentials | null;
  expires: number;
  next: number;
  interval: number;
  backoff: number;
  exchange?: Promise<AccountStatus>;
  confirming?: boolean;
}

interface Options {
  origin: string;
  store: typeof credentials | null;
  open: (url: string) => Promise<void>;
  now?: () => number;
  transport?: typeof fetch;
}

const signedOut = { state: "signedOut" } as const;

interface Credential {
  token: string;
  store: typeof credentials | null;
}

export function createAccount({
  origin,
  store,
  open,
  now = () => performance.now(),
  transport,
}: Options) {
  const api = deviceClient(origin, transport);
  const url = origin + "/device";
  let active: Active = signedOut;
  // Keep the identity of the displayed session private, even during a concurrent refresh.
  let selected: Credential | null = null;
  let restoring: Credential | null = null;
  let pending: Pending | undefined;
  let cancellation = new AbortController();
  let operation = Promise.resolve();

  // Serialize restoration and credential changes. Cancellation never queues behind an OS prompt.
  function serialize(action: () => Promise<AccountStatus>) {
    const result = operation.then(action);
    operation = result.then(
      () => {},
      () => {},
    );
    return result;
  }

  function activate(viewer: Viewer, credential: Credential | null): Active {
    selected = credential;
    active =
      viewer.state === "signedIn" ? { ...viewer, temporary: credential?.store === null } : viewer;
    return active;
  }

  function waiting(attempt: Pending): AccountStatus {
    return {
      state: "pending",
      code: attempt.code,
      url,
      retrying: attempt.backoff > 0,
      retryMs: Math.max(1, Math.ceil(Math.min(attempt.next, attempt.expires) - now())),
    };
  }

  function current(attempt: Pending) {
    if (attempt !== pending) return false;
    if (now() >= attempt.expires) {
      pending = undefined;
      throw "ACCOUNT_EXPIRED";
    }
    return true;
  }

  async function restoreOrStart(start: boolean, signal: AbortSignal): Promise<AccountStatus> {
    if (signal.aborted) return active;
    if (pending && now() < pending.expires) return waiting(pending);
    pending = undefined;
    let destination = store;
    const temporary = selected?.store === null ? selected : null;
    let token = temporary?.token ?? null;
    if (token == null && store) {
      try {
        token = await store.load();
      } catch (reason) {
        if (!start || reason !== "ACCOUNT_STORAGE") throw reason;
        // A locked store may contain another session. Never overwrite it.
        destination = null;
      }
    }
    if (signal.aborted) return active;
    if (token != null) {
      restoring = { token, store: temporary ? null : store };
      let viewer: Viewer;
      try {
        viewer = await api.viewer(token, signal);
      } finally {
        restoring = null;
      }
      if (signal.aborted) return active;
      // A failed refresh of the same credential must not discard unsaved work.
      // This can keep an open workspace but can never unlock one at startup.
      if (
        viewer.state === "offline" &&
        selected?.token === token &&
        (active.state === "signedIn" || (active.state === "offline" && active.keepWorkspace))
      ) {
        active = { state: "offline", keepWorkspace: true };
        return active;
      }
      if (viewer.state !== "signedOut") return activate(viewer, temporary ?? { token, store });
      // A verified null session invalidates the UI even if the OS refuses cleanup.
      activate(signedOut, null);
      if (!temporary && store) {
        try {
          await store.delete(token);
        } catch {
          if (!start) throw "ACCOUNT_CLEANUP";
          destination = null;
        }
      }
    }
    if (signal.aborted) return active;
    activate(signedOut, null);
    if (!start) return signedOut;
    const grant = await api.issue(signal);
    if (signal.aborted) return active;
    const issued = now();
    pending = {
      code: grant.code,
      deviceCode: grant.deviceCode,
      store: destination,
      interval: grant.interval,
      next: issued + grant.interval,
      expires: issued + grant.lifetime,
      backoff: 0,
    };
    // Ignore verification URLs in the response. Manual entry remains available if opening fails.
    void open(url + "?user_code=" + grant.code).catch(() => {});
    return waiting(pending);
  }

  function check(start: boolean) {
    const { signal } = cancellation;
    return serialize(() => restoreOrStart(start, signal)).catch((reason: unknown) => {
      if (signal.aborted) return active;
      throw reason;
    });
  }

  async function install(
    attempt: Pending,
    token: string,
    onConfirm?: () => void,
  ): Promise<AccountStatus> {
    const { signal } = cancellation;
    const { store } = attempt;
    let committed = false;
    let revocation: Promise<boolean> | undefined;
    const revoke = () => (revocation ??= api.revoke(token));
    let writing = false;
    let removal: Promise<boolean> | undefined;
    function cancel() {
      // Queue a matching deletion before the page can unload, even during an OS prompt.
      if (writing) removal = store?.delete(token).catch(() => false);
      void revoke();
    }
    try {
      if (!current(attempt)) return active;
      signal.addEventListener("abort", cancel, { once: true });
      const viewer = await api.viewer(token, signal);
      return await serialize(async () => {
        if (!current(attempt)) return active;
        if (viewer.state === "signedOut") throw "ACCOUNT_EXPIRED";
        let receipt: number | null = null;
        try {
          if (store) {
            writing = true;
            receipt = await store.save(token).catch(() => null);
            if (!current(attempt)) return active;
            if (receipt !== null) {
              // The OS can commit before the IPC reply arrives. Stop accepting
              // cancellation and expiry before dispatching that irreversible write.
              attempt.confirming = true;
              onConfirm?.();
              await store.confirm(receipt);
            }
          }
          pending = undefined;
          committed = true;
          return activate(viewer, { token, store: receipt === null ? null : store });
        } finally {
          writing = false;
          if (!committed && receipt !== null && !(await removal)) await store?.delete(token);
        }
      });
    } finally {
      signal.removeEventListener("abort", cancel);
      if (!committed) await revoke();
    }
  }

  async function poll(attempt: Pending, onConfirm?: () => void): Promise<AccountStatus> {
    try {
      const result = await api.exchange(attempt.deviceCode);
      if (result.state === "authorized") return await install(attempt, result.token, onConfirm);
      if (!current(attempt)) return active;
      if (result.state === "slowDown") attempt.interval += 5000;
      attempt.backoff =
        result.state === "retry"
          ? Math.min(60_000, Math.max(attempt.interval, attempt.backoff) * 2)
          : 0;
      attempt.next =
        now() +
        Math.max(attempt.interval, attempt.backoff, result.state === "retry" ? result.delay : 0);
      return waiting(attempt);
    } catch (reason) {
      if (pending === attempt) pending = undefined;
      throw reason;
    } finally {
      attempt.exchange = undefined;
    }
  }

  async function status(onConfirm?: () => void): Promise<AccountStatus> {
    if (!pending) return check(false);
    const attempt = pending;
    if (attempt.exchange) return attempt.exchange;
    current(attempt);
    if (now() < attempt.next) return waiting(attempt);
    attempt.exchange = poll(attempt, onConfirm);
    return attempt.exchange;
  }

  function cancelSignIn() {
    if (pending?.confirming && pending.exchange) return pending.exchange;
    cancellation.abort();
    cancellation = new AbortController();
    pending = undefined;
    return active;
  }

  async function signOut() {
    if (pending?.confirming) await pending.exchange;
    const waiting = !!pending;
    const credential = selected ?? restoring;
    cancelSignIn();
    if (waiting || !credential) return active;
    const { signal } = cancellation;
    return serialize(async () => {
      const { token, store } = credential;
      if (store && !(await store.delete(token))) {
        // Another instance replaced or cleared this slot. Never revoke its credential.
        activate(signedOut, null);
        try {
          return await restoreOrStart(false, signal);
        } catch (reason) {
          if (reason === "ACCOUNT_STORAGE") throw "ACCOUNT_CHANGED";
          throw reason;
        }
      }
      activate(signedOut, null);
      if (!(await api.revoke(token))) throw "ACCOUNT_LOCAL_ONLY";
      return signedOut;
    });
  }

  return { status, startSignIn: () => check(true), cancelSignIn, signOut };
}
