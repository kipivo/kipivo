import { Navigate, Outlet, useLocation, useNavigate } from "@tanstack/react-router";
import {
  type ReactNode,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { isMyGo } from "mygo-runtime";
import { KipivoIcon } from "@kipivo/ui";
import { Account } from "../../mygo.gen";
import { getWebAuthClient, normalizeAuthError, type AuthUser } from "./client";

export function SessionLoading() {
  return (
    <div className="text-center">
      <KipivoIcon size={80} className="mx-auto block" />
      <output className="mt-4 block text-sm text-secondary">正在检查登录状态…</output>
    </div>
  );
}

async function readUser(native: boolean, apiUrl: string): Promise<AuthUser | null> {
  if (native) return Account.session(apiUrl);
  const result = await getWebAuthClient().getSession();
  if (result.error && result.error.status !== 401) throw result.error;
  const user = result.data?.user;
  return user?.id ? { id: user.id, name: user.name, email: user.email } : null;
}

type Credentials = { name?: string; email: string; password: string };

function useSessionController() {
  const native = isMyGo();
  const navigate = useNavigate();
  const [user, setUser] = useState<AuthUser | null>(null);
  const [apiUrl, setApiUrl] = useState("");
  const [checking, setChecking] = useState(true);
  const [cleanup, setCleanup] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [notice, setNotice] = useState("");
  const [errorMessage, setErrorMessage] = useState("");
  const [attempt, setAttempt] = useState(0);
  const generation = useRef(0);

  useEffect(() => {
    let active = true;
    async function restore() {
      try {
        const url = native ? await Account.serviceURL() : window.location.origin;
        if (!active) return;
        setApiUrl(url);
        if (native && (await Account.cleanupPending(url))) {
          if (!active) return;
          setCleanup(true);
          setNotice("上次退出未完成，本机凭据待清除，已暂停登录和同步。");
          return;
        }
        const restored = await readUser(native, url);
        if (active && restored?.id) {
          setUser(restored);
          if (attempt > 0) void navigate({ to: "/", replace: true });
        }
      } catch {
        if (active) setErrorMessage("暂时无法验证登录状态，请检查账号服务后重试。");
      } finally {
        if (active) setChecking(false);
      }
    }
    void restore();
    return () => {
      active = false;
    };
  }, [attempt, native, navigate]);

  const expire = useCallback(() => {
    generation.current++;
    setUser(null);
    setErrorMessage("登录已失效，请重新登录。");
  }, []);

  // A live session can keep working through a transient outage. Only a
  // verified identity can enter on launch or after a sign-out.
  useEffect(() => {
    if (!user) return;
    const version = generation.current;
    let active = true;
    let pending = false;
    async function verify() {
      if (pending || document.hidden || version !== generation.current) return;
      pending = true;
      try {
        const current = await readUser(native, apiUrl);
        if (active && version === generation.current && current?.id !== user?.id) expire();
      } catch {
        // Recheck on the next focus or reconnect.
      } finally {
        pending = false;
      }
    }
    const timer = window.setInterval(verify, 60_000);
    window.addEventListener("focus", verify);
    window.addEventListener("online", verify);
    document.addEventListener("visibilitychange", verify);
    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener("focus", verify);
      window.removeEventListener("online", verify);
      document.removeEventListener("visibilitychange", verify);
    };
  }, [user, native, apiUrl, expire]);

  function retry() {
    setChecking(true);
    setNotice("");
    setErrorMessage("");
    setAttempt((n) => n + 1);
  }

  async function retryCleanup() {
    setSubmitting(true);
    try {
      await Account.retryCredentialCleanup(apiUrl);
      setCleanup(false);
      setNotice("本机凭据已清除。请在其他已登录设备检查服务器会话。");
    } catch {
      setNotice("本机凭据仍未清除，请检查系统钥匙串权限。");
    } finally {
      setSubmitting(false);
    }
  }

  async function login({ name, email, password }: Credentials) {
    if (cleanup || submitting || checking || !apiUrl) return;
    setNotice("");
    setErrorMessage("");
    setSubmitting(true);
    try {
      let verified: AuthUser | null;
      if (native) {
        const input = { baseUrl: apiUrl, email, password };
        verified =
          name === undefined
            ? await Account.signIn(input)
            : await Account.signUp({ ...input, name });
      } else {
        const auth = getWebAuthClient();
        const result =
          name === undefined
            ? await auth.signIn.email({ email, password })
            : await auth.signUp.email({ name, email, password });
        if (result.error?.code === "EMAIL_NOT_VERIFIED") return "verify";
        if (result.error) throw result.error;
        if (name !== undefined && result.data?.token === null) return "sent";
        verified = await readUser(false, apiUrl);
        if (verified?.id !== result.data?.user?.id) verified = null;
      }
      if (!verified?.id) {
        setErrorMessage("未能确认登录会话，请重新登录。");
        return;
      }
      setUser(verified);
      await navigate({ to: "/", replace: true });
    } catch (error) {
      if (String(error).includes("account.verify_email"))
        return name === undefined ? "verify" : "sent";
      setErrorMessage(normalizeAuthError(error));
    } finally {
      setSubmitting(false);
    }
  }

  async function signOut() {
    if (submitting) return;
    generation.current++;
    setSubmitting(true);
    setErrorMessage("");
    setUser(null);
    try {
      if (native) {
        const result = await Account.signOut(apiUrl);
        setCleanup(!result.localRemoved);
        setNotice(
          (result.localRemoved
            ? "已从本机退出。"
            : result.restartBlocked
              ? "本机凭据待清除，已暂停登录和同步。"
              : "退出失败，重启后可能仍会登录。") +
            (result.remoteRevoked
              ? "服务器会话已注销。"
              : "服务器会话未确认注销，请在其他设备检查。"),
        );
      } else {
        const res = await getWebAuthClient().signOut();
        if (res.error) throw res.error;
      }
    } catch {
      setErrorMessage("未能确认退出，重新打开时可能仍会登录。");
    } finally {
      setSubmitting(false);
    }
  }

  return {
    native,
    user,
    apiUrl,
    cleanup,
    notice,
    checking,
    submitting,
    errorMessage,
    setErrorMessage,
    login,
    signOut,
    expire,
    retry,
    retryCleanup,
  };
}

const SessionContext = createContext<ReturnType<typeof useSessionController> | null>(null);
export function useSession() {
  const session = useContext(SessionContext);
  if (!session) throw Error("Missing SessionGate");
  return session;
}

export function SessionGate({ login }: { login: ReactNode }) {
  const session = useSessionController();
  const loginPage = useLocation({ select: (location) => location.pathname === "/login" });
  if (session.checking || (session.submitting && session.user)) return <SessionLoading />;
  if (!session.user && !loginPage)
    return (
      <>
        <SessionLoading />
        <Navigate to="/login" replace />
      </>
    );
  return (
    <SessionContext.Provider value={session}>
      {/* The router can publish the target location before the previous outlet detaches. */}
      {session.user ? <Outlet key={session.user.workspaceId ?? session.user.id} /> : login}
    </SessionContext.Provider>
  );
}
