import type { WorkbenchHost } from "@kipivo/blocks";
import { Button } from "@kipivo/ui";
import { useNavigate } from "@tanstack/react-router";
import type { UnlistenFn } from "@tauri-apps/api/event";
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";

type Session = { apiUrl: string; token: string | null };

const SessionContext = createContext<ReturnType<typeof useSessionState> | null>(null);

export function DesktopSessionProvider({ children }: { children: ReactNode }) {
  return <SessionContext.Provider value={useSessionState()}>{children}</SessionContext.Provider>;
}

export function useDesktopSession() {
  const value = useContext(SessionContext);
  if (!value) throw new Error("Missing DesktopSessionProvider");
  return value;
}

function useSessionState() {
  const navigate = useNavigate();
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
        const { invoke } = await import("@tauri-apps/api/core");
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
      const { listen } = await import("@tauri-apps/api/event");
      if (!active) return;
      const addListener = async (listener: Promise<UnlistenFn>) => {
        const unlisten = await listener;
        if (active) cleanup.push(unlisten);
        else unlisten();
      };
      await Promise.all([
        addListener(listen("desktop-session-changed", () => void load())),
        addListener(
          listen<string>("desktop-sign-in-error", ({ payload }) => {
            if (active) {
              setError(payload);
              setWaiting(false);
            }
          }),
        ),
      ]);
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
    void import("@tauri-apps/api/core")
      .then(({ invoke }) => (active ? invoke<string>("ensure_runner") : ""))
      .then(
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
          const { fetch: nativeFetch } = await import("@tauri-apps/plugin-http");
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
          const { invoke } = await import("@tauri-apps/api/core");
          await invoke("desktop_sign_out");
          setSession({ ...session, token: null });
          setRunner(undefined);
          await navigate({ to: "/", replace: true });
        },
      },
      onForeground(refresh) {
        window.addEventListener("focus", refresh);
        return () => window.removeEventListener("focus", refresh);
      },
    };
  }, [navigate, session]);

  async function signIn() {
    setWaiting(true);
    setError(undefined);
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("start_sign_in");
    } catch (failure) {
      setError(String(failure));
      setWaiting(false);
    }
  }

  return { host, runner, waiting, error, signIn, ready: Boolean(session) };
}

export function DesktopTitlebar() {
  const { host, runner } = useDesktopSession();
  return (
    <div
      data-tauri-drag-region
      className="desktop-titlebar sticky top-0 z-20 flex min-h-9 items-center justify-between gap-2 border-b border-line bg-panel py-1 text-xs text-muted-foreground"
    >
      <span className="pointer-events-none font-medium">Kipivo Desktop</span>
      {host && runner && <span role="status">{runner}</span>}
    </div>
  );
}

export function DesktopSignIn() {
  const { error, waiting, signIn, ready } = useDesktopSession();
  return (
    <div className="mx-auto grid max-w-lg gap-4 px-6 py-16">
      <h1 className="text-3xl font-semibold tracking-tight">Sign in to Kipivo</h1>
      <p className="text-muted-foreground">Use your browser to connect the desktop workspace.</p>
      {error && (
        <p role="alert" className="text-danger">
          {error}
        </p>
      )}
      {waiting && (
        <p role="status" className="text-muted-foreground">
          Complete sign-in in your browser, then choose “Open Kipivo Desktop”.
        </p>
      )}
      <Button
        className="w-fit"
        variant="primary"
        onClick={() => void signIn()}
        disabled={!ready && !error}
      >
        {waiting ? "Open a new sign-in" : "Continue in browser"}
      </Button>
    </div>
  );
}
