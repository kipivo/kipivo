import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import type { HostCapabilities, ConsoleHost } from "@kipivo/blocks";
import { Button, Input } from "@kipivo/ui";
import { useNavigate } from "@tanstack/react-router";
import type { UnlistenFn } from "@tauri-apps/api/event";
import {
  createContext,
  useContext,
  useEffect,
  useId,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { runnerStatusLabel } from "./runner-status";

type Session = {
  apiUrl: string;
  token: string | null;
  account?: HostCapabilities["account"];
  canBindLocalRepository: boolean;
  canRelayTerminal: boolean;
  canFocusTerminal: boolean;
};
const titlebarHeight = 36;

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
  const [runnerState, setRunnerState] = useState<{ token: string; status: string }>();
  const token = session?.token;
  const runner = !token
    ? undefined
    : runnerState?.token === token
      ? runnerState.status
      : "checking";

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
    void Promise.all([import("@tauri-apps/api/core"), import("@tauri-apps/api/webviewWindow")])
      .then(([{ invoke }, { getCurrentWebviewWindow }]) =>
        active && getCurrentWebviewWindow().label === "main" ? invoke<string>("ensure_runner") : "",
      )
      .then(
        (message) => {
          if (active) setRunnerState({ token, status: message });
        },
        (failure) => {
          if (active) setRunnerState({ token, status: String(failure) });
        },
      );
    return () => {
      active = false;
    };
  }, [token]);

  const host = useMemo<ConsoleHost | undefined>(() => {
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
        diagnosticVersion: async () => (await import("@tauri-apps/api/app")).getVersion(),
        nativeDiagnostics: async (enabled) =>
          (await import("@tauri-apps/api/core")).invoke("desktop_diagnostics", { enabled }),
        sidebarTopInset: titlebarHeight,
        account: session.account,
        openExternal: async (url) => {
          const { invoke } = await import("@tauri-apps/api/core");
          await invoke("desktop_open_billing_url", { url });
        },
        openBrowserSecurity: async (workspaceId) => {
          const { invoke } = await import("@tauri-apps/api/core");
          await invoke("desktop_open_browser_security", { workspaceId });
        },
        promptLinkBase: () => "kipivo://prompt",
        shortPromptLinkBase: () => session.apiUrl,
        copyText: (text) => navigator.clipboard.writeText(text),
        focusTerminal: session.canFocusTerminal
          ? async (approvalId) => {
              const { invoke } = await import("@tauri-apps/api/core");
              await invoke("desktop_focus_terminal", { approvalId });
            }
          : undefined,
        terminalApprovalNotification: session.canFocusTerminal
          ? async (notice) => {
              const { invoke } = await import("@tauri-apps/api/core");
              return invoke<"open" | "approve" | undefined>("desktop_notify_terminal_approval", {
                notice,
              });
            }
          : undefined,
        openLocalPath: session.canBindLocalRepository
          ? async ({ projectId, runId, branch }) => {
              const { invoke } = await import("@tauri-apps/api/core");
              await invoke("desktop_open_worktree", { projectId, runId, branch });
            }
          : undefined,
        scanLocalRepositories: session.canBindLocalRepository
          ? async (workspaceId, title) => {
              const { invoke } = await import("@tauri-apps/api/core");
              return invoke("desktop_scan_local_repositories", { workspaceId, title });
            }
          : undefined,
        bindScannedRepositories: session.canBindLocalRepository
          ? async (workspaceId, ids) => {
              const { invoke } = await import("@tauri-apps/api/core");
              return invoke("desktop_bind_scanned_repositories", { workspaceId, ids });
            }
          : undefined,
        bindLocalRepository: session.canBindLocalRepository
          ? async (workspaceId, title) => {
              const { invoke } = await import("@tauri-apps/api/core");
              return invoke<string | null>("desktop_bind_local_repository", { workspaceId, title });
            }
          : undefined,
        signOut: async () => {
          const { invoke } = await import("@tauri-apps/api/core");
          await invoke("desktop_sign_out");
          setSession({ ...session, token: null });
          setRunnerState(undefined);
          await navigate({ to: "/console", replace: true });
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

  return {
    host,
    runner,
    waiting,
    error,
    signIn,
    apiUrl: session?.apiUrl,
    ready: Boolean(session),
    canRelayTerminal: Boolean(token && session?.canRelayTerminal),
  };
}

export function DesktopTitlebar() {
  const locale = useLocale();
  const { host, runner, canRelayTerminal } = useDesktopSession();
  const { away, changing, failed, toggle } = useAway(canRelayTerminal, runner);
  const status = runner ? runnerStatusLabel(runner, locale) : undefined;
  return (
    <div
      data-tauri-drag-region
      className="desktop-titlebar sticky top-0 z-20 flex items-center justify-between gap-2 bg-sidebar py-1 text-xs text-muted-foreground select-none"
      style={{ height: titlebarHeight }}
    >
      <span className="pointer-events-none shrink-0 font-medium text-muted-foreground/90">
        Kipivo Desktop
      </span>
      <span className="flex min-w-0 items-center gap-2">
        {host && status && (
          <span
            role="status"
            className="inline-flex min-w-0 items-center gap-1.5 truncate rounded-full bg-card/80 px-2 py-0.5 text-[11px] text-muted-foreground ring-1 ring-border"
            title={status}
          >
            <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-success" />
            <span className="truncate">{status}</span>
          </span>
        )}
        {away !== undefined && (
          <button
            type="button"
            className={`shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-ring ${
              away
                ? "bg-warning-soft text-warning"
                : "bg-card/80 text-muted-foreground ring-1 ring-border hover:text-foreground"
            }`}
            aria-pressed={away}
            disabled={changing}
            onClick={() => void toggle(!away)}
          >
            {away ? m.approvalAwayOn({}, { locale }) : m.approvalAwayOff({}, { locale })}
          </button>
        )}
        {failed && (
          <span role="alert" className="text-destructive">
            {m.approvalAwayFailed({}, { locale })}
          </span>
        )}
      </span>
    </div>
  );
}

function useAway(enabled: boolean, runner: string | undefined) {
  const [away, setAway] = useState<boolean>();
  const [failed, setFailed] = useState(false);
  const [changing, setChanging] = useState(false);

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    let unlisten: UnlistenFn | undefined;
    async function load() {
      try {
        const { invoke } = await import("@tauri-apps/api/core");
        const value = await invoke<boolean>("desktop_away");
        if (active) setAway(value);
      } catch {
        if (active) setAway(undefined);
      }
    }
    void import("@tauri-apps/api/event")
      .then(({ listen }) => listen("desktop-away-changed", () => void load()))
      .then((cleanup) => {
        if (active) unlisten = cleanup;
        else cleanup();
      })
      .catch(() => undefined);
    window.addEventListener("focus", load);
    void load();
    return () => {
      active = false;
      window.removeEventListener("focus", load);
      unlisten?.();
    };
  }, [enabled, runner]);

  async function toggle(value: boolean) {
    setChanging(true);
    setFailed(false);
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      setAway(await invoke<boolean>("desktop_away", { enabled: value }));
    } catch {
      setFailed(true);
    } finally {
      setChanging(false);
    }
  }

  return { away: enabled ? away : undefined, failed: enabled && failed, changing, toggle };
}

export function DesktopSignIn() {
  const locale = useLocale();
  const { error, waiting, signIn, ready, apiUrl } = useDesktopSession();
  const [saving, setSaving] = useState(false);
  return (
    <div className="mx-auto grid max-w-lg gap-4 px-6 py-16">
      <h1 className="text-3xl font-semibold tracking-tight">{m.publicSignIn({}, { locale })}</h1>
      <p className="text-muted-foreground">{m.desktopBrowserHelp({}, { locale })}</p>
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      {waiting && (
        <p role="status" className="text-muted-foreground">
          {m.desktopFinishSignIn({}, { locale })}
        </p>
      )}
      <Button
        className="w-fit"
        variant="primary"
        onClick={() => void signIn()}
        disabled={saving || (!ready && !error)}
      >
        {waiting ? m.desktopNewSignIn({}, { locale }) : m.desktopContinue({}, { locale })}
      </Button>
      {apiUrl && (
        <ControlPlaneSettings key={apiUrl} apiUrl={apiUrl} saving={saving} setSaving={setSaving} />
      )}
    </div>
  );
}

function ControlPlaneSettings({
  apiUrl,
  saving,
  setSaving,
}: {
  apiUrl: string;
  saving: boolean;
  setSaving: (saving: boolean) => void;
}) {
  const id = useId();
  const locale = useLocale();
  const [error, setError] = useState<string>();
  async function save(url: string) {
    setSaving(true);
    setError(undefined);
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("desktop_set_api_url", { apiUrl: url });
    } catch (failure) {
      setError(String(failure));
      setSaving(false);
    }
  }
  return (
    <details className="border-t border-border pt-4">
      <summary className="w-fit cursor-pointer text-sm font-medium">
        {m.desktopSelfHosted({}, { locale })}
      </summary>
      <form
        method="post"
        aria-label={m.desktopControlPlaneSettings({}, { locale })}
        className="mt-3 grid gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (saving) return;
          const url = String(new FormData(event.currentTarget).get("apiUrl"));
          void save(url);
        }}
      >
        <label htmlFor={id} className="text-sm font-medium">
          {m.desktopControlPlaneUrl({}, { locale })}
        </label>
        <Input
          id={id}
          name="apiUrl"
          type="url"
          required
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          defaultValue={apiUrl}
          disabled={saving}
          aria-describedby={`${id}-hint${error ? ` ${id}-error` : ""}`}
          onChange={() => setError(undefined)}
        />
        <p id={`${id}-hint`} className="text-sm text-muted-foreground">
          {m.desktopControlPlaneHint({}, { locale })}
        </p>
        {error && (
          <p id={`${id}-error`} role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <Button type="submit" className="w-fit" disabled={saving}>
          {saving ? m.desktopRestarting({}, { locale }) : m.desktopSaveRestart({}, { locale })}
        </Button>
      </form>
    </details>
  );
}
