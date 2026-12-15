import { Link } from "@tanstack/react-router";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { isMyGo } from "mygo-runtime";
import { KipivoIcon } from "@kipivo/ui";
import { SessionList } from "./SessionList";
import { PreferencePanel } from "./PreferencePanel";
import { Account } from "../../mygo.gen";
import { getWebAuthClient, normalizeAuthError, type AuthUser } from "./client";

type AuthMode = "sign-in" | "sign-up";

const DEFAULT_DESKTOP_API_URL = "http://127.0.0.1:3001";

export function WebAuthView({ onBack }: { onBack?: () => void } = {}) {
  const native = isMyGo();
  const [mode, setMode] = useState<AuthMode>("sign-in");
  const [apiUrl, setApiUrl] = useState(DEFAULT_DESKTOP_API_URL);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [cleanup, setCleanup] = useState(false);
  const [notice, setNotice] = useState("");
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
  const [checking, setChecking] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const handleExpired = useCallback(() => {
    setUser(null);
    setErrorMessage("登录已失效，请重新登录后继续同步");
  }, []);

  useEffect(() => {
    let active = true;
    const loadSession = async (): Promise<AuthUser | null> => {
      if (native) {
        const pending = await Account.cleanupPending(apiUrl);
        if (!active) return null;
        setCleanup(pending);
        if (pending) {
          setNotice("上次退出未完成，本机凭据待清除，已暂停同步。");
          return null;
        }
        const u = await Account.session(apiUrl);
        return u ? { id: u.id, name: u.name, email: u.email } : null;
      }
      const res = await getWebAuthClient().getSession();
      const u = res.data?.user;
      return u ? { id: u.id, name: u.name, email: u.email } : null;
    };

    loadSession().then(
      (loaded) => {
        if (!active) return;
        setUser(loaded);
        setChecking(false);
      },
      (error: unknown) => {
        if (!active) return;
        setErrorMessage(normalizeAuthError(error));
        setChecking(false);
      },
    );
    return () => {
      active = false;
    };
  }, [apiUrl, native]);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (cleanup || submitting || checking) return;
    setNotice("");
    setErrorMessage(null);
    setSubmitting(true);
    try {
      if (native) {
        const u =
          mode === "sign-up"
            ? await Account.signUp({
                baseUrl: apiUrl.trim(),
                name: name.trim(),
                email: email.trim(),
                password,
              })
            : await Account.signIn({
                baseUrl: apiUrl.trim(),
                email: email.trim(),
                password,
              });
        setUser({ id: u.id, name: u.name, email: u.email });
        setPassword("");
        return;
      }

      const auth = getWebAuthClient();
      if (mode === "sign-up") {
        const res = await auth.signUp.email({
          name: name.trim(),
          email: email.trim(),
          password,
        });
        if (res.error) {
          setErrorMessage(normalizeAuthError(res.error));
          return;
        }
        const u = res.data?.user;
        if (u) setUser({ id: u.id, name: u.name, email: u.email });
        setPassword("");
      } else {
        const res = await auth.signIn.email({
          email: email.trim(),
          password,
        });
        if (res.error) {
          setErrorMessage(normalizeAuthError(res.error));
          return;
        }
        const u = res.data?.user;
        if (u) setUser({ id: u.id, name: u.name, email: u.email });
        setPassword("");
      }
    } catch (error) {
      setErrorMessage(normalizeAuthError(error));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSignOut() {
    setErrorMessage(null);
    setSubmitting(true);
    try {
      if (native) {
        const result = await Account.signOut(apiUrl.trim());
        setUser(null);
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
        return;
      }
      const auth = getWebAuthClient();
      const res = await auth.signOut();
      if (res.error) {
        setErrorMessage(normalizeAuthError(res.error));
        return;
      }
      setUser(null);
    } catch (error) {
      setErrorMessage(normalizeAuthError(error));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="w-full max-w-sm">
      <div className="mb-6 text-center">
        <KipivoIcon size={64} className="mx-auto block" />
        <h1 className="mt-3 text-2xl font-[680] tracking-[-0.04em] text-ink">
          Kipivo <span className="font-[420] text-secondary">Next</span>
        </h1>
      </div>

      <section
        aria-label="账号认证"
        className="rounded-2xl border border-line bg-surface p-5 text-left shadow-picker"
      >
        {notice && <output className="mb-3 block text-xs text-secondary">{notice}</output>}
        {cleanup && (
          <button
            type="button"
            disabled={submitting}
            className="mb-3 text-xs text-accent"
            onClick={() => void retryCleanup()}
          >
            重试清除本机凭据
          </button>
        )}
        {checking ? (
          <p className="text-center text-xs text-secondary">正在检查登录状态…</p>
        ) : user ? (
          <div className="space-y-4">
            <div>
              <p className="text-xs text-secondary">当前已登录</p>
              <p className="mt-1 text-sm font-semibold text-ink">{user.name}</p>
              <p className="text-xs text-secondary">{user.email}</p>
            </div>
            {native && <SessionList key={apiUrl + user.id} baseUrl={apiUrl} owner={user.id} />}
            <PreferencePanel
              key={JSON.stringify([apiUrl, user.id])}
              baseUrl={apiUrl.trim()}
              accountId={user.id}
              native={native}
              onExpired={handleExpired}
            />
            {errorMessage ? (
              <p role="alert" className="rounded-xl bg-hover px-3 py-2 text-xs text-accent">
                {errorMessage}
              </p>
            ) : null}
            <div className="flex items-center justify-between gap-2 pt-1">
              <Link
                to="/"
                onClick={onBack}
                className="rounded-xl border border-line px-3 py-1.5 text-xs text-secondary hover:text-ink"
              >
                返回首页
              </Link>
              <button
                type="button"
                disabled={submitting}
                onClick={() => void handleSignOut()}
                className="rounded-xl bg-ink px-3 py-1.5 text-xs font-medium text-canvas hover:opacity-90 disabled:opacity-50"
              >
                {submitting ? "退出中…" : "退出登录"}
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={(event) => void handleSubmit(event)} className="space-y-3">
            <div className="flex rounded-xl border border-line bg-hover p-0.5 text-xs">
              <button
                type="button"
                onClick={() => {
                  setMode("sign-in");
                  setErrorMessage(null);
                }}
                className={`flex-1 rounded-lg py-1.5 font-medium transition-colors ${
                  mode === "sign-in" ? "bg-surface text-ink shadow-picker" : "text-secondary"
                }`}
              >
                登录
              </button>
              <button
                type="button"
                onClick={() => {
                  setMode("sign-up");
                  setErrorMessage(null);
                }}
                className={`flex-1 rounded-lg py-1.5 font-medium transition-colors ${
                  mode === "sign-up" ? "bg-surface text-ink shadow-picker" : "text-secondary"
                }`}
              >
                注册
              </button>
            </div>

            {native ? (
              <label className="block space-y-1">
                <span className="text-xs text-secondary">账号服务地址</span>
                <input
                  type="url"
                  required
                  value={apiUrl}
                  disabled={submitting}
                  onChange={(event) => {
                    setNotice("");
                    setCleanup(false);
                    setApiUrl(event.target.value);
                    setErrorMessage(null);
                  }}
                  placeholder={DEFAULT_DESKTOP_API_URL}
                  className="w-full rounded-xl border border-line bg-canvas px-3 py-2 text-xs text-ink outline-none focus:border-accent"
                />
              </label>
            ) : null}

            {mode === "sign-up" ? (
              <label className="block space-y-1">
                <span className="text-xs text-secondary">昵称</span>
                <input
                  type="text"
                  required
                  autoComplete="name"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  placeholder="输入昵称"
                  className="w-full rounded-xl border border-line bg-canvas px-3 py-2 text-xs text-ink outline-none focus:border-accent"
                />
              </label>
            ) : null}

            <label className="block space-y-1">
              <span className="text-xs text-secondary">邮箱</span>
              <input
                type="email"
                required
                autoComplete="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                placeholder="you@example.com"
                className="w-full rounded-xl border border-line bg-canvas px-3 py-2 text-xs text-ink outline-none focus:border-accent"
              />
            </label>

            <label className="block space-y-1">
              <span className="text-xs text-secondary">密码</span>
              <input
                type="password"
                required
                minLength={8}
                autoComplete={mode === "sign-up" ? "new-password" : "current-password"}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                placeholder="至少 8 位密码"
                className="w-full rounded-xl border border-line bg-canvas px-3 py-2 text-xs text-ink outline-none focus:border-accent"
              />
            </label>

            {errorMessage ? (
              <p role="alert" className="rounded-xl bg-hover px-3 py-2 text-xs text-accent">
                {errorMessage}
              </p>
            ) : null}

            <button
              type="submit"
              disabled={submitting || checking || cleanup}
              className="w-full rounded-xl bg-ink py-2 text-xs font-medium text-canvas hover:opacity-90 disabled:opacity-50"
            >
              {submitting
                ? mode === "sign-up"
                  ? "注册中…"
                  : "登录中…"
                : mode === "sign-up"
                  ? "创建账号"
                  : "登录"}
            </button>

            <div className="pt-1 text-center">
              <Link to="/" onClick={onBack} className="text-xs text-secondary hover:text-ink">
                返回首页
              </Link>
            </div>
          </form>
        )}
      </section>
    </div>
  );
}
