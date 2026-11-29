import type { WorkbenchHost } from "@kipivo/blocks";
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";

type Session = "loading" | "signed-in" | "signed-out" | "error";
const SessionContext = createContext<Session>("loading");
export const useBrowserSession = () => useContext(SessionContext);

export class AuthRequestError extends Error {
  constructor(
    readonly code: string | undefined,
    readonly status: number,
  ) {
    super("Authentication request failed");
  }
}

export async function authRequest(path: string, body?: object) {
  const result = await fetch(`/api/auth/${path}`, {
    credentials: "same-origin",
    ...(body && {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  });
  if (!result.ok) {
    const error = await result.json().catch(() => null);
    throw new AuthRequestError(
      typeof error?.code === "string" ? error.code : undefined,
      result.status,
    );
  }
  return result.json();
}

// Keep the session check scoped to the browser document across auth and workbench navigation.
let currentSession: Session = "loading";
let sessionRequest: Promise<Session> | undefined;

function loadBrowserSession() {
  return (sessionRequest ??= authRequest("get-session")
    .then<Session, Session>(
      (result) => (result?.user ? "signed-in" : "signed-out"),
      () => "error",
    )
    .then((session) => {
      currentSession = session;
      return session;
    }));
}

export function BrowserSessionProvider({
  children,
  initialSession,
}: {
  children: ReactNode;
  initialSession?: Session;
}) {
  const [session, setSession] = useState(() => initialSession ?? currentSession);
  useEffect(() => {
    let active = true;
    void loadBrowserSession().then((value) => {
      if (active) setSession(value);
    });
    return () => {
      active = false;
    };
  }, []);
  return <SessionContext.Provider value={session}>{children}</SessionContext.Provider>;
}

// Browser capabilities are invoked after hydration. The host can also render on the server.
export function createBrowserHost(baseUrl: string): WorkbenchHost {
  return {
    client: {
      baseUrl,
      fetch: (input, init) => window.fetch(input, init),
      auth: { kind: "cookie" },
    },
    capabilities: {
      copyText: (text) => navigator.clipboard.writeText(text),
      signOut: async () => {
        await authRequest("sign-out", {});
        window.location.replace("/");
      },
      accountDeleted: async () => {
        await authRequest("sign-out", {}).catch(() => undefined);
        window.location.replace("/sign-in");
      },
    },
    onForeground(refresh) {
      const onChange = () => {
        if (document.visibilityState === "visible") refresh();
      };
      document.addEventListener("visibilitychange", onChange);
      return () => document.removeEventListener("visibilitychange", onChange);
    },
  };
}
