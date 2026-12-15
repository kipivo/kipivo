import { useEffect, useState, type FormEvent } from "react";
import { Account } from "../../mygo.gen";
import { getWebAuthClient } from "./client";

type Purpose = "verify" | "reset";
const inputClass =
  "mt-1 w-full rounded-xl border border-line bg-canvas px-3 py-2 text-sm text-ink outline-none focus:border-accent";

export function useEmailCodes(native: boolean, enabled: boolean) {
  const [available, setAvailable] = useState(false);
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    const request = native
      ? Account.emailCodesEnabled()
      : getWebAuthClient()
          .$fetch<{ emailCodes: boolean }>("/capabilities")
          .then((r) => r.data?.emailCodes === true);
    void request.then(
      (value) => {
        if (active) setAvailable(value);
      },
      () => {
        if (active) setAvailable(false);
      },
    );
    return () => {
      active = false;
    };
  }, [native, enabled]);
  return available;
}

async function submitCode(
  native: boolean,
  purpose: Purpose,
  email: string,
  otp: string,
  password: string,
) {
  if (native) {
    const action = otp ? purpose : purpose === "verify" ? "request-verification" : "request-reset";
    return Account.emailCode({
      action,
      email,
      code: otp || undefined,
      password: otp && purpose === "reset" ? password : undefined,
    });
  }
  const client = getWebAuthClient().emailOtp;
  const result =
    purpose === "reset"
      ? otp
        ? await client.resetPassword({ email, otp, password })
        : await client.requestPasswordReset({ email })
      : otp
        ? await client.verifyEmail({ email, otp })
        : await client.sendVerificationOtp({ email, type: "email-verification" });
  if (result.error) throw result.error;
}

export function EmailCodeForm({
  native,
  purpose,
  initialEmail,
  sentOnSignup,
  onBack,
}: {
  native: boolean;
  purpose: Purpose;
  initialEmail: string;
  sentOnSignup: boolean;
  onBack: (email: string, notice?: string) => void;
}) {
  const reset = purpose === "reset";
  const [email, setEmail] = useState(initialEmail);
  const [sent, setSent] = useState(sentOnSignup);
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function run(send: boolean) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await submitCode(native, purpose, email.trim(), send ? "" : code, password);
      if (send) {
        setSent(true);
        setCode("");
      } else
        onBack(email.trim(), reset ? "密码已更新，请使用新密码登录。" : "邮箱已验证，请登录。");
    } catch (err) {
      const limited =
        String(err).includes("rate_limit") || (err as { status?: number })?.status === 429;
      setError(
        limited
          ? "请求过于频繁，请稍后再试。"
          : send
            ? "发送失败，请稍后重试。"
            : "验证码无效或已过期，请重新获取。",
      );
    } finally {
      setBusy(false);
    }
  }
  function submit(e: FormEvent) {
    e.preventDefault();
    void run(!sent);
  }
  return (
    <form onSubmit={submit}>
      <fieldset className="space-y-3 text-xs" disabled={busy}>
        <legend className="mb-3 text-base font-semibold">{reset ? "重置密码" : "验证邮箱"}</legend>
        <label className="block">
          邮箱
          <input
            className={inputClass}
            type="email"
            autoComplete="email"
            required
            readOnly={sent}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </label>
        {sent && (
          <>
            <output className="text-secondary">
              如果该邮箱可以接收验证码，请在 5 分钟内输入邮件中的 6 位数字。
            </output>
            <label className="block">
              验证码
              <input
                required
                autoComplete="one-time-code"
                className={inputClass}
                inputMode="numeric"
                pattern="[0-9]{6}"
                maxLength={6}
                value={code}
                onChange={(e) => setCode(e.target.value)}
              />
            </label>
            {reset && (
              <label className="block">
                新密码
                <input
                  className={inputClass}
                  type="password"
                  required
                  autoComplete="new-password"
                  minLength={8}
                  maxLength={128}
                  placeholder="至少 8 位密码"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
              </label>
            )}
          </>
        )}
        {error && (
          <p role="alert" className="text-accent">
            {error}
          </p>
        )}
        <button
          type="submit"
          className="w-full rounded-xl bg-ink py-2 font-medium text-canvas disabled:opacity-50"
        >
          {busy ? "处理中…" : !sent ? "发送验证码" : reset ? "确认重置密码" : "确认验证邮箱"}
        </button>
        <div className="flex justify-between">
          <button type="button" onClick={() => onBack(email)}>
            返回登录
          </button>
          {sent && (
            <button type="button" className="text-accent" onClick={() => void run(true)}>
              重新发送
            </button>
          )}
        </div>
      </fieldset>
    </form>
  );
}
