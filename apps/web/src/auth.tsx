import type { WorkbenchHost } from "@kipivo/blocks";
import { useLocale } from "@kipivo/i18n";
import {
  publicCheckingSession,
  publicGitHub,
  publicSignInError,
  publicUnreachable,
  publicWorkspace,
} from "@kipivo/i18n/messages";
import { Button, Notice } from "@kipivo/ui";
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { Landing } from "./landing";

type Session = "loading" | "signed-in" | "signed-out" | "error";
const SessionContext = createContext<Session>("loading");
export const useBrowserSession = () => useContext(SessionContext);

async function authRequest(path: string, body?: object) {
  const result = await fetch(`/api/auth/${path}`, {
    credentials: "same-origin",
    ...(body && {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  });
  if (!result.ok) throw new Error("Authentication request failed");
  return result.json();
}

export function BrowserSessionProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session>("loading");
  useEffect(() => {
    let active = true;
    void authRequest("get-session").then(
      (result) => {
        if (active) setSession(result?.user ? "signed-in" : "signed-out");
      },
      () => {
        if (active) setSession("error");
      },
    );
    return () => {
      active = false;
    };
  }, []);
  return <SessionContext.Provider value={session}>{children}</SessionContext.Provider>;
}

// This factory is called only after the browser session effect succeeds.
export function createBrowserHost(): WorkbenchHost {
  return {
    client: {
      baseUrl: window.location.origin,
      fetch: window.fetch.bind(window),
      auth: { kind: "cookie" },
    },
    capabilities: {
      copyText: (text) => navigator.clipboard.writeText(text),
      signOut: async () => {
        await authRequest("sign-out", {});
        window.location.replace("/");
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

export function BrowserSignIn() {
  const locale = useLocale();
  const session = useBrowserSession();
  const [action, setAction] = useState<"idle" | "pending" | "error">("idle");
  const [username, setUsername] = useState("");

  async function signIn(development: boolean) {
    setAction("pending");
    try {
      if (development) {
        await authRequest("dev-login", { username });
        window.location.reload();
        return;
      }
      const result = await authRequest("sign-in/social", {
        provider: "github",
        callbackURL: window.location.href,
      });
      const destination = new URL(result.url);
      if (destination.origin !== "https://github.com") throw new Error("Invalid OAuth destination");
      window.location.assign(destination);
    } catch {
      setAction("error");
    }
  }

  return (
    <Landing locale={locale}>
      <h2 className="text-lg font-semibold">{publicWorkspace({}, { locale })}</h2>
      {session === "loading" ? (
        <Notice>{publicCheckingSession({}, { locale })}</Notice>
      ) : session === "error" ? (
        <Notice retry={() => window.location.reload()}>{publicUnreachable({}, { locale })}</Notice>
      ) : (
        <>
          <Button
            variant="primary"
            disabled={action === "pending"}
            onClick={() => void signIn(false)}
          >
            {publicGitHub({}, { locale })}
          </Button>
          {import.meta.env.DEV && import.meta.env.VITE_KIPIVO_DEV_LOGIN === "1" && (
            <form
              className="grid gap-2 border-t border-line pt-4"
              onSubmit={(event) => {
                event.preventDefault();
                void signIn(true);
              }}
            >
              <label className="text-sm font-medium" htmlFor="dev-username">
                Development username
              </label>
              <input
                className="h-control-md rounded-control border border-line px-3"
                id="dev-username"
                value={username}
                onChange={(event) => setUsername(event.target.value)}
                autoComplete="username"
                required
                maxLength={40}
              />
              <Button type="submit" disabled={action === "pending"}>
                Dev Login
              </Button>
            </form>
          )}
          {action === "error" && (
            <p role="alert" className="text-sm text-danger">
              {publicSignInError({}, { locale })}
            </p>
          )}
        </>
      )}
    </Landing>
  );
}
