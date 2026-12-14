import { createStore } from "zustand/vanilla";
import type { AuthClient } from "@kipivo/auth/client";
import type { AuthSession, CloudDeviceSummary } from "@kipivo/auth";

type AccountState = {
  session: AuthSession | null;
  checking: boolean;
  devices: CloudDeviceSummary[];
  revoking: ReadonlySet<string>;
  loading: boolean;
  error: "devices.loadError" | "devices.revokeError" | null;
};
const signedOut: AccountState = {
  session: null,
  revoking: new Set<string>(),
  checking: false,
  devices: [],
  loading: false,
  error: null,
};

export function createAccountStore(client: AuthClient) {
  const store = createStore<AccountState>()(() => ({
    ...signedOut,
    checking: true,
    loading: true,
  }));
  let generation = 0;
  let sessionEpoch = 0;
  function publishSession(session: AuthSession | null, error: AccountState["error"] = null) {
    const current = store.getState().session;
    const changed =
      !session || current?.user.id !== session.user.id || current.sessionId !== session.sessionId;
    if (changed) sessionEpoch++;
    if (!session) {
      store.setState({ ...signedOut, error });
      return;
    }
    store.setState({
      session,
      checking: false,
      ...(changed ? { devices: [], revoking: new Set<string>() } : {}),
    });
  }
  let pending: Promise<void> | undefined;
  let watchingDevices = false;

  async function read(id: number) {
    let session: AuthSession | null;
    try {
      session = await client.getSession();
    } catch {
      if (id === generation) publishSession(null, "devices.loadError");
      return;
    }
    if (id !== generation) return;
    if (!session) {
      publishSession(null);
      return;
    }
    // Publishing the header can synchronously mount the devices route.
    publishSession(session);
    if (id !== generation) return;
    if (!watchingDevices) {
      store.setState({ loading: false });
      return;
    }
    try {
      const devices = await client.listDevices();
      if (id === generation && watchingDevices) store.setState({ devices, loading: false });
    } catch {
      if (id === generation && watchingDevices)
        store.setState({ loading: false, error: "devices.loadError" });
    }
  }
  function refresh() {
    if (pending) return pending;
    const id = ++generation;
    store.setState({ checking: true, loading: true, error: null });
    pending = read(id).finally(() => {
      if (id === generation) pending = undefined;
    });
    return pending;
  }
  function clear() {
    generation++;
    pending = undefined;
    publishSession(null);
  }
  function watchDevices() {
    watchingDevices = true;
    // If the header has finished reading but its promise is still settling,
    // the new route needs a fresh request rather than the completed one.
    if (pending && !store.getState().loading) pending = undefined;
    void refresh();
    return () => {
      watchingDevices = false;
      store.setState({ devices: [], error: null, loading: store.getState().checking });
    };
  }
  async function revoke(id: string): Promise<boolean> {
    const current = sessionEpoch;
    const { session, loading, revoking } = store.getState();
    if (!session || loading || revoking.has(id)) return false;
    store.setState({ revoking: new Set(revoking).add(id), error: null });
    try {
      await client.revokeDevice(id);
      if (current !== sessionEpoch || !watchingDevices) return true;
      // An in-flight list may have been read before the revocation committed.
      pending = undefined;
      await refresh();
      return true;
    } catch {
      if (current === sessionEpoch && watchingDevices)
        store.setState({ error: "devices.revokeError" });
      return false;
    } finally {
      if (current === sessionEpoch) {
        const next = new Set(store.getState().revoking);
        next.delete(id);
        store.setState({ revoking: next });
      }
    }
  }
  return { store, client, refresh, watchDevices, clear, revoke };
}
