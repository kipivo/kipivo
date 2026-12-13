import { useRouterState } from "@tanstack/react-router";
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { createAuthClient } from "@kipivo/auth/client";
import { createAccountStore } from "./account-store";

const AccountContext = createContext<ReturnType<typeof createAccountStore> | null>(null);

function accountFor(apiBaseUrl: string) {
  return createAccountStore(createAuthClient({ apiBaseUrl }));
}

export function AccountProvider({ children }: { children: ReactNode }) {
  // The provider is instantiated separately for each server render and browser root.
  const [account] = useState(() => accountFor(""));
  // Declare the data needed by this route before the session request starts.
  // The device panel can hydrate after the header has already rendered.
  const devices = useRouterState({
    select: (state) => state.matches.some((match) => match.routeId === "/devices"),
  });
  useEffect(() => {
    if (devices) return account.watchDevices();
    void account.refresh();
  }, [account, devices]);
  useEffect(() => {
    function changed() {
      account.clear();
      void account.refresh();
    }
    window.addEventListener("kipivo:auth-changed", changed);
    return () => window.removeEventListener("kipivo:auth-changed", changed);
  }, [account]);
  return <AccountContext.Provider value={account}>{children}</AccountContext.Provider>;
}

export function useAccount(apiBaseUrl = "") {
  const shared = useContext(AccountContext);
  return useMemo(
    () => (apiBaseUrl || !shared ? accountFor(apiBaseUrl) : shared),
    [shared, apiBaseUrl],
  );
}
