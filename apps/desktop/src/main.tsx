import { Button } from "@kipivo/ui";
import { Workbench, type WorkbenchHost } from "@kipivo/web";
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { fetch as nativeFetch } from "@tauri-apps/plugin-http";
import { useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import "./app.css";

type Session = { apiUrl: string; token: string | null };

function DesktopApp() {
  const [session, setSession] = useState<Session>();
  const [error, setError] = useState<string>();
  const [waiting, setWaiting] = useState(false);
  const [runner, setRunner] = useState<string>();
  const token = session?.token;

  useEffect(() => {
    let active = true;
    const cleanup: UnlistenFn[] = [];
    async function load() {
      try {
        const current = await invoke<Session>("desktop_session");
        if (active) {
          setSession(current);
          setError(undefined);
          setWaiting(false);
        }
      } catch (failure) {
        if (active) {
          setError(String(failure));
          setWaiting(false);
        }
      }
    }
    async function attach() {
      for (const listener of [
        listen("desktop-session-changed", () => void load()),
        listen<string>("desktop-sign-in-error", ({ payload }) => {
          if (active) {
            setError(payload);
            setWaiting(false);
          }
        }),
      ]) {
        const unlisten = await listener;
        if (active) cleanup.push(unlisten);
        else unlisten();
      }
      if (active) await load();
    }
    void attach().catch(() => {
      if (active) setError("Could not subscribe to desktop sign-in.");
    });
    return () => {
      active = false;
      for (const unlisten of cleanup) unlisten();
    };
  }, []);

  useEffect(() => {
    if (!token) return;
    let active = true;
    setRunner("Checking local runner…");
    void invoke<string>("ensure_runner").then(
      (message) => {
        if (active) setRunner(message);
      },
      (failure) => {
        if (active) setRunner(String(failure));
      },
    );
    return () => {
      active = false;
    };
  }, [token]);

  const host = useMemo<WorkbenchHost | undefined>(() => {
    if (!session?.token) return;
    return {
      client: {
        baseUrl: session.apiUrl,
        fetch: async (input, init) => {
          const response = await nativeFetch(input, {
            ...init,
            maxRedirections: 0,
            connectTimeout: 10_000,
          });
          if (response.status === 401)
            setSession((current) => (current === session ? { ...session, token: null } : current));
          return response;
        },
        auth: { kind: "bearer", getToken: () => session.token },
      },
      capabilities: {
        copyText: (text) => navigator.clipboard.writeText(text),
        signOut: async () => {
          await invoke("desktop_sign_out");
          setSession({ ...session, token: null });
          setRunner(undefined);
          history.replaceState(null, "", "/");
        },
      },
      onForeground(refresh) {
        window.addEventListener("focus", refresh);
        return () => window.removeEventListener("focus", refresh);
      },
    };
  }, [session]);

  async function signIn() {
    setWaiting(true);
    setError(undefined);
    try {
      await invoke("start_sign_in");
    } catch (failure) {
      setError(String(failure));
      setWaiting(false);
    }
  }

  return (
    <>
      <div
        data-tauri-drag-region
        className="desktop-titlebar sticky top-0 z-20 flex min-h-9 items-center justify-between gap-2 border-b border-line bg-panel py-1 text-xs text-muted"
      >
        <span className="pointer-events-none font-medium">Kipivo Desktop</span>
        {host && runner && <span role="status">{runner}</span>}
      </div>
      {host ? (
        <Workbench host={host} />
      ) : (
        <main className="mx-auto grid max-w-lg gap-4 px-6 py-16">
          <h1 className="text-3xl font-semibold tracking-tight">Sign in to Kipivo</h1>
          <p className="text-muted">Use your browser to connect the desktop workspace.</p>
          {error && (
            <p role="alert" className="text-danger">
              {error}
            </p>
          )}
          {waiting && (
            <p role="status" className="text-muted">
              Complete sign-in in your browser, then choose “Open Kipivo Desktop”.
            </p>
          )}
          <Button
            className="w-fit"
            variant="primary"
            onClick={() => void signIn()}
            disabled={!session && !error}
          >
            {waiting ? "Open a new sign-in" : "Continue in browser"}
          </Button>
        </main>
      )}
    </>
  );
}

createRoot(document.getElementById("root")!).render(<DesktopApp />);
