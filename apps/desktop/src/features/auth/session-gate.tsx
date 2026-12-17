import { Navigate, Outlet, useMatch, useNavigate } from "@tanstack/react-router";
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
import { socialError, startWebOAuth, type Provider } from "./social";
import { Account } from "../../mygo.gen";
import { devCredentialHint, sqliteDev } from "../../lib/dev-storage";
import { toast } from "@kipivo/ui/toast";
import { credentialHint, getWebAuthClient, loginFeedback, type AuthUser } from "./client";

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
  const [pendingProvider, setPendingProvider] = useState<Provider | null>(null);
  const [notice, setNotice] = useState("");
  const [errorMessage, setErrorMessage] = useState("");
  const [attempt, setAttempt] = useState(0);
  const generation = useRef(0);

  useEffect(() => {
    let active = true;
    async function restore() {
      try {
        const startup = native ? await Account.startup() : null;
        const url = startup ? startup.baseUrl : window.location.origin;
        if (!active) return;
        setApiUrl(url);
        if (!native && attempt === 0) {
          const query = new URLSearchParams(window.location.search);
          if (query.get("oauth") === "failed") {
            setErrorMessage(socialError(query.get("error")));
            void navigate({ to: "/login", replace: true, search: {} });
          }
        }
        if (startup?.cleanupPending) {
          setCleanup(true);
          setNotice("上次退出未完成，本机凭据待清除，已暂停登录和同步。");
          return;
        }
        const restored = await readUser(native, url);
        if (active && restored?.id) {
          setUser(restored);
          if (attempt > 0) void navigate({ to: "/", replace: true });
        }
      } catch (error) {
        if (active)
          setErrorMessage(credentialHint(error) ?? "暂时无法验证登录状态，请检查账号服务后重试。");
      } finally {
        if (active) setChecking(false);
      }
    }
    queueMicrotask(() => {
      if (active) void restore();
    });
    return () => {
      active = false;
    };
  }, [attempt, native, navigate]);

  const expire = useCallback((reason = "登录已失效，请重新登录。") => {
    toast.dismiss("auth");
    generation.current++;
    setUser(null);
    setErrorMessage(reason);
  }, []);

  const updateUser = useCallback((next: AuthUser) => {
    setUser((prev) => (prev && prev.id === next.id ? { ...prev, ...next } : prev));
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
      } catch (error) {
        // Losing credential access locks the workspace. Network failures can retry.
        const hint = credentialHint(error);
        if (active && version === generation.current && hint) expire(hint);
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
      setNotice(sqliteDev ? devCredentialHint : "本机凭据仍未清除，请检查系统钥匙串权限。");
    } finally {
      setSubmitting(false);
    }
  }

  async function socialLogin(provider: Provider) {
    if (user || checking || cleanup || submitting || !apiUrl) return;
    setSubmitting(true);
    setPendingProvider(provider);
    setErrorMessage("");
    setNotice("");
    try {
      if (!native) {
        await startWebOAuth(provider, false);
        return;
      }
      const verified = await Account.socialLogin(provider, "");
      if (!verified?.id || !verified.workspaceId) throw Error("account.session_unconfirmed");
      setUser(verified);
      toast.success("已登录", { id: "auth" });
      await navigate({ to: "/", replace: true });
    } catch (error) {
      setErrorMessage(socialError(error));
    } finally {
      setPendingProvider(null);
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
      if (!verified?.id) throw new Error("account.session_unconfirmed");
      setUser(verified);
      toast.success(name === undefined ? "已登录" : "账号已创建，已登录", { id: "auth" });
      await navigate({ to: "/", replace: true });
    } catch (error) {
      if (String(error).includes("account.verify_email"))
        return name === undefined ? "verify" : "sent";
      const feedback = loginFeedback(error, name !== undefined);
      setErrorMessage(feedback.hint);
      if (feedback.title) toast.warning(feedback.title, { id: "auth", duration: 5000 });
      else toast.dismiss("auth");
      if (feedback.showLogin) return "login";
    } finally {
      setSubmitting(false);
    }
  }

  async function signOut() {
    if (checking || submitting) return;
    generation.current++;
    toast.dismiss();
    // Hide the workspace immediately, but do not show login with the old session still active.
    setChecking(true);
    setErrorMessage("");
    setUser(null);
    try {
      if (native) {
        const result = await Account.signOut(apiUrl);
        setCleanup(!result.localRemoved);
        if (result.localRemoved && result.remoteRevoked) {
          toast.success("已退出登录", { id: "auth" });
          return;
        }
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
        toast.success("已退出登录", { id: "auth" });
      }
    } catch {
      setErrorMessage("未能确认退出，重新打开时可能仍会登录。");
    } finally {
      setChecking(false);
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
    pendingProvider,
    socialLogin,
    signOut,
    expire,
    updateUser,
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
  const loginPage = useMatch({
    from: "/(app)/_layout/login",
    shouldThrow: false,
    select: () => true,
  });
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
