import type { HostCapabilities, ConsoleHost } from "@kipivo/blocks";
import {
  createContext,
  startTransition,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";

type Session = "loading" | "signed-in" | "signed-out" | "error";
type SessionState = { status: Session; account?: HostCapabilities["account"] };
const SessionContext = createContext<SessionState>({ status: "loading" });
export const useBrowserSession = () => useContext(SessionContext).status;
export const useBrowserAccount = () => useContext(SessionContext).account;

export class AuthRequestError extends Error {
  constructor(
    readonly code: string | undefined,
    readonly status: number,
  ) {
    super("Authentication request failed");
  }
}

export async function authRequest(path: string, body?: object, headers?: Record<string, string>) {
  const result = await fetch(`/api/auth/${path}`, {
    credentials: "same-origin",
    ...(body && {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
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

// Keep the session check scoped to the browser document across auth and console navigation.
let currentSession: SessionState = { status: "loading" };
let sessionRequest: Promise<SessionState> | undefined;

function loadBrowserSession() {
  return (sessionRequest ??= authRequest("get-session")
    .then<SessionState, SessionState>(
      (result) => {
        if (!result?.user) return { status: "signed-out" };
        const { name, email } = result.user;
        return {
          status: "signed-in",
          account: {
            name: typeof name === "string" ? name : undefined,
            email: typeof email === "string" ? email : undefined,
          },
        };
      },
      () => ({ status: "error" }),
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
  const [session, setSession] = useState(() =>
    initialSession ? { status: initialSession } : currentSession,
  );
  useEffect(() => {
    let active = true;
    void loadBrowserSession().then((value) => {
      // Avoid interrupting hydration of the server-rendered console with a session update.
      if (active) startTransition(() => setSession(value));
    });
    return () => {
      active = false;
    };
  }, []);
  return <SessionContext.Provider value={session}>{children}</SessionContext.Provider>;
}

// Browser capabilities are invoked after hydration. The host can also render on the server.
export function createBrowserHost(baseUrl: string): ConsoleHost {
  return {
    client: {
      baseUrl,
      fetch: (input, init) => window.fetch(input, init),
      auth: { kind: "cookie" },
    },
    capabilities: {
      diagnosticVersion: () => import.meta.env.VITE_KIPIVO_VERSION ?? "0.0.0",
      webAuth: authRequest,
      promptLinkBase: () => baseUrl + "/dispatch",
      shortPromptLinkBase: () => baseUrl,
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
