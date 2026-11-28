import { Button } from "@kipivo/ui";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { Landing, Notice } from "./landing";
import { Workbench, type WorkbenchHost } from "./workbench";
import "./app.css";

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

function continueSession() {
  if (location.pathname === "/sign-in") location.replace("/");
  else location.reload();
}

const desktopParams = new URLSearchParams(location.search);
const desktopSignIn = location.pathname === "/desktop-sign-in";
const challenge = desktopParams.get("code_challenge") ?? "";
const state = desktopParams.get("state") ?? "";
const validDesktopSignIn = [challenge, state].every((value) => /^[A-Za-z0-9_-]{43}$/.test(value));

const host: WorkbenchHost = {
  client: { baseUrl: location.origin, fetch: window.fetch.bind(window), auth: { kind: "cookie" } },
  capabilities: {
    copyText: (text) => navigator.clipboard.writeText(text),
    signOut: async () => {
      await authRequest("sign-out", {});
      location.replace("/");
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

function BrowserApp() {
  const [session, setSession] = useState<"loading" | "signed-in" | "signed-out" | "error">(
    "loading",
  );
  const [action, setAction] = useState<"idle" | "pending" | "error">("idle");
  const [username, setUsername] = useState("");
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
  if (desktopSignIn && !validDesktopSignIn)
    return (
      <Landing>
        <Notice>Start a new sign-in from the Kipivo desktop app.</Notice>
      </Landing>
    );
  if (desktopSignIn && session === "signed-in")
    return (
      <Landing>
        <h2 className="text-lg font-semibold">Connect Kipivo Desktop</h2>
        <p className="text-sm text-muted">
          Continue if you just requested sign-in from Kipivo Desktop.
        </p>
        <form method="post" action="/api/desktop/authorize">
          <input type="hidden" name="code_challenge" value={challenge} />
          <input type="hidden" name="state" value={state} />
          <Button type="submit" variant="primary">
            Open Kipivo Desktop
          </Button>
        </form>
      </Landing>
    );
  if (session === "signed-in") return <Workbench host={host} />;

  async function signIn(development: boolean) {
    setAction("pending");
    try {
      if (development) {
        await authRequest("dev-login", { username });
        continueSession();
        return;
      }
      const result = await authRequest("sign-in/social", {
        provider: "github",
        callbackURL: location.href,
      });
      const destination = new URL(result.url);
      if (destination.origin !== "https://github.com") throw new Error("Invalid OAuth destination");
      location.assign(destination);
    } catch {
      setAction("error");
    }
  }
  return (
    <Landing>
      <h2 className="text-lg font-semibold">Sign in to your workspace</h2>
      {session === "loading" ? (
        <Notice>Checking session…</Notice>
      ) : session === "error" ? (
        <Notice retry={() => location.reload()}>The control plane could not be reached.</Notice>
      ) : (
        <>
          <Button
            variant="primary"
            disabled={action === "pending"}
            onClick={() => void signIn(false)}
          >
            Continue with GitHub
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
                maxLength={32}
                pattern="[a-z0-9][a-z0-9\x2d]{0,31}"
              />
              <Button type="submit" disabled={action === "pending"}>
                Dev Login
              </Button>
            </form>
          )}
          {action === "error" && (
            <p role="alert" className="text-sm text-danger">
              Sign-in failed. Try again.
            </p>
          )}
        </>
      )}
    </Landing>
  );
}

createRoot(document.getElementById("root")!).render(<BrowserApp />);
