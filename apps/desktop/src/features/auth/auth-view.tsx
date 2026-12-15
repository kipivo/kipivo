import { Link } from "@tanstack/react-router";
import { useState, type FormEvent } from "react";
import { KipivoIcon } from "@kipivo/ui";
import { toast } from "@kipivo/ui/toast";
import { desktopDev, sqliteDev } from "../../lib/dev-storage";
import { DesktopVersion } from "../home/desktop-version";
import { AccountProfilePanel } from "./account-profile-panel";
import { EmailCodeForm } from "./email-code-form";
import { useAuthCapabilities } from "./social";
import { LoginMethodsPanel, SocialButtons } from "./social-controls";
import { SessionList } from "./session-list";
import { PreferencePanel } from "./preference-panel";
import { useSession } from "./session-gate";

type AuthMode = "sign-in" | "sign-up";

export function AuthView({
  onBack,
  embedded = false,
}: { onBack?: () => void; embedded?: boolean } = {}) {
  const {
    native,
    user,
    apiUrl,
    cleanup,
    notice,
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
  } = useSession();
  const [mode, setMode] = useState<AuthMode>("sign-in");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [methodsVersion, setMethodsVersion] = useState(0);

  const { emailCodes, providers, failed, retryCapabilities } = useAuthCapabilities(
    native,
    !!apiUrl && !cleanup,
  );
  const [recovery, setRecovery] = useState<"verify" | "sent" | "reset" | null>(null);

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (submitting || cleanup || !apiUrl) return;
    void login({
      name: mode === "sign-up" ? name.trim() : undefined,
      email: email.trim(),
      password,
    }).then((result) => {
      if (result === "login") setMode("sign-in");
      if (result === "verify" || result === "sent") setRecovery(result);
    });
    setPassword("");
  }

  if (user) {
    const accountSections = (
      <div key={JSON.stringify([apiUrl, user.id])} className="space-y-4 text-left">
        {notice && (
          <output className="block rounded-xl border border-line bg-canvas px-3.5 py-2 text-xs text-secondary">
            {notice}
          </output>
        )}
        {failed && (
          <button
            type="button"
            disabled={submitting}
            onClick={retryCapabilities}
            className="w-full rounded-xl border border-line bg-canvas px-3.5 py-2 text-center text-xs text-accent hover:bg-hover"
          >
            登录方式加载失败，点击重试
          </button>
        )}
        {cleanup && (
          <button
            type="button"
            disabled={submitting}
            className="rounded-xl border border-line bg-canvas px-3.5 py-2 text-xs text-accent hover:bg-hover"
            onClick={() => void retryCleanup()}
          >
            重试清除本机凭据
          </button>
        )}
        <AccountProfilePanel
          user={user}
          native={native}
          onUserUpdated={updateUser}
          onPasswordChanged={() => setMethodsVersion((v) => v + 1)}
          onDeleted={() => expire("")}
          loginMethods={
            providers.length > 0 ? (
              <LoginMethodsPanel
                key={user.id + ":" + methodsVersion}
                providers={providers}
                native={native}
                owner={user.id}
              />
            ) : undefined
          }
          sessions={native ? <SessionList baseUrl={apiUrl} owner={user.id} /> : undefined}
          preferences={
            <PreferencePanel
              baseUrl={apiUrl.trim()}
              accountId={user.id}
              native={native}
              onExpired={expire}
            />
          }
          onSignOut={() => void signOut()}
          signingOut={submitting}
        />
        {errorMessage ? (
          <p role="alert" className="rounded-xl bg-hover px-3.5 py-2.5 text-xs text-accent">
            {errorMessage}
          </p>
        ) : null}
      </div>
    );

    if (embedded) {
      return <div className="w-full">{accountSections}</div>;
    }

    return (
      <div className="w-full max-w-2xl text-left">
        <header className="mb-5 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <KipivoIcon size={28} className="block shrink-0" />
            <h1 className="text-base font-semibold tracking-[-0.02em] text-ink">账户设置</h1>
          </div>
          <Link
            to="/"
            onClick={onBack}
            className="rounded-lg border border-line bg-surface px-3 py-1.5 text-xs font-medium text-ink transition-colors hover:bg-hover"
          >
            返回首页
          </Link>
        </header>
        <section aria-label="账号认证">{accountSections}</section>
      </div>
    );
  }

  return (
    <div className="w-full max-w-sm">
      <div className="mb-5 text-center [@media(max-height:740px)]:mb-2 [@media(max-height:740px)]:flex [@media(max-height:740px)]:items-center [@media(max-height:740px)]:justify-center [@media(max-height:740px)]:gap-2">
        <KipivoIcon
          size={64}
          className="mx-auto block [@media(max-height:740px)]:mx-0 [@media(max-height:740px)]:size-8"
        />
        <h1 className="mt-3 text-2xl font-[680] tracking-[-0.04em] text-ink [@media(max-height:740px)]:mt-0 [@media(max-height:740px)]:text-lg">
          {native && desktopDev ? "Kipivo · 本地开发" : "Kipivo"}
        </h1>
        <p className="mt-2 text-sm text-secondary [@media(max-height:740px)]:hidden">
          登录后进入工作区
        </p>
      </div>

      <section
        aria-label="账号认证"
        className="rounded-2xl border border-line bg-surface p-5 text-left shadow-picker [@media(max-height:740px)]:p-3"
      >
        {native && sqliteDev && (
          <p className="mb-3 text-xs text-secondary">
            会话保存在开发用 SQLite 数据库中，请使用测试账号。
          </p>
        )}
        {notice && <output className="mb-3 block text-xs text-secondary">{notice}</output>}
        {failed && (
          <button
            type="button"
            disabled={submitting}
            onClick={retryCapabilities}
            className="mb-3 w-full text-center text-xs text-accent"
          >
            登录方式加载失败，点击重试
          </button>
        )}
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
        {recovery && !cleanup ? (
          <EmailCodeForm
            native={native}
            purpose={recovery === "reset" ? "reset" : "verify"}
            initialEmail={email}
            sentOnSignup={recovery === "sent"}
            onBack={(value, message) => {
              setEmail(value);
              setMode("sign-in");
              setRecovery(null);
              setPassword("");
              setErrorMessage("");
              if (message) toast.success(message, { id: "auth" });
            }}
          />
        ) : (
          <form onSubmit={handleSubmit}>
            <SocialButtons
              providers={providers}
              native={native}
              disabled={submitting}
              pending={pendingProvider}
              start={(provider) => {
                setPassword("");
                void socialLogin(provider);
              }}
            />
            <fieldset disabled={submitting || cleanup} className="min-w-0 space-y-3">
              <div className="flex rounded-xl border border-line bg-hover p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => {
                    setMode("sign-in");
                    setErrorMessage("");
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
                    setErrorMessage("");
                  }}
                  className={`flex-1 rounded-lg py-1.5 font-medium transition-colors ${
                    mode === "sign-up" ? "bg-surface text-ink shadow-picker" : "text-secondary"
                  }`}
                >
                  注册
                </button>
              </div>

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
                disabled={submitting || cleanup || !apiUrl}
                className="w-full rounded-xl bg-ink py-2 text-xs font-medium text-canvas hover:opacity-90 disabled:opacity-50"
              >
                {submitting && !pendingProvider
                  ? mode === "sign-up"
                    ? "注册中…"
                    : "登录中…"
                  : mode === "sign-up"
                    ? "创建账号"
                    : "登录"}
              </button>

              {emailCodes && mode === "sign-in" && (
                <div className="flex justify-between text-xs text-secondary">
                  <button
                    type="button"
                    onClick={() => {
                      setPassword("");
                      setRecovery("verify");
                    }}
                  >
                    验证邮箱
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setPassword("");
                      setRecovery("reset");
                    }}
                  >
                    忘记密码？
                  </button>
                </div>
              )}
              {errorMessage && !cleanup && (
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => {
                    if (failed) retryCapabilities();
                    retry();
                  }}
                  className="w-full text-center text-xs text-secondary hover:text-ink"
                >
                  重新检查登录状态
                </button>
              )}
            </fieldset>
          </form>
        )}
      </section>
      <div className="mt-4 space-y-1 text-center text-xs text-secondary [@media(max-height:740px)]:mt-2">
        {native && apiUrl && <p className="wrap-anywhere">账号服务 · {apiUrl}</p>}
        {native ? <DesktopVersion /> : <span>浏览器预览</span>}
      </div>
    </div>
  );
}
