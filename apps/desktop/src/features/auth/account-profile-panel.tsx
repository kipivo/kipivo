import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { toast } from "@kipivo/ui/toast";
import type { AuthUser } from "./client";
import {
  changeAccountPassword,
  deleteUserAccountRequest,
  getLoginMethods,
  setInitialPassword,
  updateAccountProfile,
} from "./social";

function formatAccountActionError(error: unknown, fallback: string) {
  const text =
    error && typeof error === "object" && "message" in error
      ? String(error.message)
      : String(error ?? "");
  if (/reauthenticate/.test(text)) return "请重新登录后再执行此操作。";
  if (/invalid_credentials|INVALID_PASSWORD/.test(text)) return "当前密码不正确。";
  if (/password_already_set/.test(text)) return "当前账号已设置密码，请使用修改密码。";
  if (/invalid_password/.test(text)) return "新密码长度需在 8 到 128 位之间。";
  if (/invalid_email_confirmation/.test(text)) return "输入的确认邮箱与当前账号不一致。";
  if (/invalid_name/.test(text)) return "昵称不能为空且不能超过 80 个字符。";
  return fallback;
}

function userInitial(user: AuthUser) {
  const source = (user.name || user.email || "K").trim();
  return source.slice(0, 1).toUpperCase();
}

const secondaryButton =
  "shrink-0 rounded-lg border border-line bg-surface px-3 py-1.5 text-xs font-medium text-ink transition-colors hover:bg-hover disabled:opacity-50";
const inputField =
  "w-full rounded-lg border border-line bg-canvas px-3 py-1.5 text-xs text-ink outline-none transition-colors focus:border-ink/40";

export function AccountProfilePanel({
  user,
  native,
  onUserUpdated,
  onPasswordChanged,
  onDeleted,
  loginMethods,
  sessions,
  preferences,
  onSignOut,
  signingOut = false,
}: {
  user: AuthUser;
  native: boolean;
  onUserUpdated: (next: AuthUser) => void;
  onPasswordChanged: () => void;
  onDeleted: () => void;
  loginMethods?: ReactNode;
  sessions?: ReactNode;
  preferences?: ReactNode;
  onSignOut?: () => void;
  signingOut?: boolean;
}) {
  const [editingName, setEditingName] = useState(false);
  const [nameInput, setNameInput] = useState(user.name);
  const [savingName, setSavingName] = useState(false);

  const [hasPassword, setHasPassword] = useState<boolean | null>(null);
  const [passwordOpen, setPasswordOpen] = useState(false);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [revokeOthers, setRevokeOthers] = useState(true);
  const [savingPassword, setSavingPassword] = useState(false);

  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteEmail, setDeleteEmail] = useState("");
  const [deletePassword, setDeletePassword] = useState("");
  const [wipeLocal, setWipeLocal] = useState(true);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    void getLoginMethods(native, user.id).then(
      (methods) => {
        if (active) setHasPassword(methods.password);
      },
      () => {
        if (active) setHasPassword(null);
      },
    );
    return () => {
      active = false;
    };
  }, [native, user.id]);

  async function submitName(event: FormEvent) {
    event.preventDefault();
    const trimmed = nameInput.trim();
    if (!trimmed || savingName) return;
    setSavingName(true);
    setError("");
    try {
      const updated = await updateAccountProfile(native, user.id, trimmed);
      onUserUpdated(updated);
      setEditingName(false);
      toast.success("昵称已更新", { id: "profile" });
    } catch (reason) {
      setError(formatAccountActionError(reason, "更新昵称失败，请稍后重试。"));
    } finally {
      setSavingName(false);
    }
  }

  async function submitPassword(event: FormEvent) {
    event.preventDefault();
    if (savingPassword || hasPassword === null) return;
    if (newPassword !== confirmPassword) {
      setError("两次输入的新密码不一致。");
      return;
    }
    if (newPassword.length < 8 || newPassword.length > 128) {
      setError("新密码长度需在 8 到 128 位之间。");
      return;
    }
    setSavingPassword(true);
    setError("");
    const current = currentPassword;
    const next = newPassword;
    setCurrentPassword("");
    setNewPassword("");
    setConfirmPassword("");
    try {
      if (hasPassword) {
        await changeAccountPassword(native, user.id, current, next, revokeOthers);
        toast.success(revokeOthers ? "密码已更新，其他设备会话已退出" : "密码已更新", {
          id: "password",
        });
      } else {
        await setInitialPassword(native, user.id, next);
        setHasPassword(true);
        onPasswordChanged();
        toast.success("登录密码已设置", { id: "password" });
      }
      setPasswordOpen(false);
    } catch (reason) {
      setError(
        formatAccountActionError(
          reason,
          hasPassword ? "修改密码失败，请稍后重试。" : "设置密码失败，请稍后重试。",
        ),
      );
    } finally {
      setSavingPassword(false);
    }
  }

  async function submitDelete(event: FormEvent) {
    event.preventDefault();
    if (deleting) return;
    const email = deleteEmail.trim();
    if (email.toLowerCase() !== user.email.toLowerCase()) {
      setError("输入的确认邮箱与当前账号不一致。");
      return;
    }
    if (!window.confirm("永久注销此账号？该操作不可恢复。")) return;
    setDeleting(true);
    setError("");
    const pass = deletePassword;
    setDeletePassword("");
    try {
      await deleteUserAccountRequest(native, user.id, email, pass, wipeLocal);
      toast.success("账号已注销", { id: "auth" });
      onDeleted();
    } catch (reason) {
      setError(formatAccountActionError(reason, "注销账号失败，请重新登录后再试。"));
    } finally {
      setDeleting(false);
    }
  }

  const hasSecurityRows = hasPassword !== null || !!loginMethods || !!sessions;

  return (
    <div className="space-y-6">
      <section aria-label="详细信息" className="space-y-2.5">
        <h3 className="text-xs font-medium text-secondary">详细信息</h3>
        <div className="divide-y divide-line rounded-xl border border-line bg-surface">
          <div className="flex items-center justify-between gap-4 px-4 py-3">
            <span className="text-xs font-medium text-ink">头像</span>
            <span
              aria-hidden="true"
              className="flex size-8 items-center justify-center rounded-full bg-brand/15 text-xs font-semibold text-brand"
            >
              {userInitial(user)}
            </span>
          </div>

          <div className="px-4 py-3">
            <div className="flex items-center justify-between gap-4">
              <span className="text-xs font-medium text-ink">昵称</span>
              {!editingName ? (
                <div className="flex min-w-0 items-center gap-2.5">
                  <span className="truncate text-xs text-ink">{user.name}</span>
                  <button
                    type="button"
                    className={secondaryButton}
                    onClick={() => {
                      setEditingName(true);
                      setNameInput(user.name);
                      setError("");
                    }}
                  >
                    改昵称
                  </button>
                </div>
              ) : (
                <form
                  onSubmit={(e) => void submitName(e)}
                  className="flex w-full max-w-xs items-center gap-2"
                >
                  <input
                    type="text"
                    required
                    maxLength={80}
                    aria-label="新昵称"
                    value={nameInput}
                    disabled={savingName}
                    onChange={(e) => setNameInput(e.target.value)}
                    placeholder="输入新昵称"
                    className={inputField + " flex-1"}
                  />
                  <button
                    type="submit"
                    disabled={savingName || !nameInput.trim() || nameInput.trim() === user.name}
                    className="shrink-0 rounded-lg bg-ink px-3 py-1.5 text-xs font-medium text-canvas hover:opacity-90 disabled:opacity-50"
                  >
                    {savingName ? "保存中…" : "保存"}
                  </button>
                  <button
                    type="button"
                    className={secondaryButton}
                    onClick={() => {
                      setEditingName(false);
                      setNameInput(user.name);
                      setError("");
                    }}
                  >
                    取消
                  </button>
                </form>
              )}
            </div>
          </div>

          <div className="flex items-center justify-between gap-4 px-4 py-3">
            <span className="text-xs font-medium text-ink">电子邮件</span>
            <span className="truncate text-xs text-secondary">{user.email}</span>
          </div>
        </div>
      </section>

      {hasSecurityRows && (
        <section aria-label="安全" className="space-y-2.5">
          <h3 className="text-xs font-medium text-secondary">安全</h3>
          <div className="divide-y divide-line rounded-xl border border-line bg-surface">
            {hasPassword !== null && (
              <div className="px-4 py-3">
                <div className="flex items-center justify-between gap-4">
                  <div className="min-w-0">
                    <p className="text-xs font-medium text-ink">登录密码</p>
                    <p className="mt-0.5 text-[11px] text-secondary">
                      {hasPassword ? "用于邮箱登录及敏感操作验证" : "尚未设置登录密码"}
                    </p>
                  </div>
                  <button
                    type="button"
                    className={secondaryButton}
                    onClick={() => {
                      setPasswordOpen((open) => !open);
                      setCurrentPassword("");
                      setNewPassword("");
                      setConfirmPassword("");
                      setError("");
                    }}
                  >
                    {passwordOpen ? "收起" : hasPassword ? "修改密码" : "设置密码"}
                  </button>
                </div>
                {passwordOpen && (
                  <form
                    onSubmit={(e) => void submitPassword(e)}
                    className="mt-3 max-w-sm space-y-2.5 border-t border-line pt-3"
                  >
                    {hasPassword && (
                      <input
                        type="password"
                        required
                        autoComplete="current-password"
                        aria-label="当前密码"
                        value={currentPassword}
                        disabled={savingPassword}
                        onChange={(e) => setCurrentPassword(e.target.value)}
                        placeholder="当前密码"
                        className={inputField}
                      />
                    )}
                    <input
                      type="password"
                      required
                      minLength={8}
                      maxLength={128}
                      autoComplete="new-password"
                      aria-label="新密码"
                      value={newPassword}
                      disabled={savingPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                      placeholder="新密码（至少 8 位）"
                      className={inputField}
                    />
                    <input
                      type="password"
                      required
                      minLength={8}
                      maxLength={128}
                      autoComplete="new-password"
                      aria-label="确认新密码"
                      value={confirmPassword}
                      disabled={savingPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      placeholder="再次输入新密码"
                      className={inputField}
                    />
                    {hasPassword && (
                      <label className="flex items-center gap-2 text-[11px] text-secondary">
                        <input
                          type="checkbox"
                          checked={revokeOthers}
                          disabled={savingPassword}
                          onChange={(e) => setRevokeOthers(e.target.checked)}
                          className="accent-accent"
                        />
                        同时退出其他设备的登录会话
                      </label>
                    )}
                    <button
                      type="submit"
                      disabled={
                        savingPassword ||
                        (hasPassword && !currentPassword) ||
                        newPassword.length < 8 ||
                        !confirmPassword
                      }
                      className="rounded-lg bg-ink px-4 py-1.5 text-xs font-medium text-canvas hover:opacity-90 disabled:opacity-50"
                    >
                      {savingPassword ? "提交中…" : hasPassword ? "确认修改密码" : "确认设置密码"}
                    </button>
                  </form>
                )}
              </div>
            )}
            {loginMethods}
            {sessions}
          </div>
        </section>
      )}

      {preferences && (
        <section aria-label="云端偏好" className="space-y-2.5">
          <h3 className="text-xs font-medium text-secondary">云端偏好</h3>
          {preferences}
        </section>
      )}

      {(onSignOut || hasPassword !== null) && (
        <section aria-label="系统" className="space-y-2.5">
          <h3 className="text-xs font-medium text-secondary">系统</h3>
          <div className="divide-y divide-line rounded-xl border border-line bg-surface">
            {onSignOut && (
              <div className="flex items-center justify-between gap-4 px-4 py-3">
                <div className="min-w-0">
                  <p className="text-xs font-medium text-ink">当前设备登录</p>
                  <p className="mt-0.5 text-[11px] text-secondary">
                    退出当前设备的账号会话，本地数据仍会保留
                  </p>
                </div>
                <button
                  type="button"
                  disabled={signingOut}
                  onClick={onSignOut}
                  className={secondaryButton}
                >
                  {signingOut ? "退出中…" : "退出登录"}
                </button>
              </div>
            )}

            {hasPassword !== null && (
              <div className="px-4 py-3">
                <div className="flex items-center justify-between gap-4">
                  <div className="min-w-0">
                    <p className="text-xs font-medium text-ink">注销账号</p>
                    <p className="mt-0.5 text-[11px] text-secondary">
                      永久删除云端账号、登录会话与云端偏好，且无法恢复
                    </p>
                  </div>
                  <button
                    type="button"
                    className="shrink-0 rounded-lg border border-accent/40 bg-surface px-3 py-1.5 text-xs font-medium text-accent transition-colors hover:bg-accent/10"
                    onClick={() => {
                      setDeleteOpen((open) => !open);
                      setDeleteEmail("");
                      setDeletePassword("");
                      setError("");
                    }}
                  >
                    {deleteOpen ? "收起" : "永久注销"}
                  </button>
                </div>
                {deleteOpen && (
                  <form
                    onSubmit={(e) => void submitDelete(e)}
                    className="mt-3 max-w-sm space-y-2.5 border-t border-line pt-3"
                  >
                    <input
                      type="email"
                      required
                      aria-label="输入当前邮箱以确认注销"
                      value={deleteEmail}
                      disabled={deleting}
                      onChange={(e) => setDeleteEmail(e.target.value)}
                      placeholder={`输入 ${user.email} 确认`}
                      className={inputField}
                    />
                    {hasPassword && (
                      <input
                        type="password"
                        required
                        autoComplete="current-password"
                        aria-label="当前密码（确认注销）"
                        value={deletePassword}
                        disabled={deleting}
                        onChange={(e) => setDeletePassword(e.target.value)}
                        placeholder="输入当前密码确认"
                        className={inputField}
                      />
                    )}
                    {native && (
                      <label className="flex items-center gap-2 text-[11px] text-secondary">
                        <input
                          type="checkbox"
                          checked={wipeLocal}
                          disabled={deleting}
                          onChange={(e) => setWipeLocal(e.target.checked)}
                          className="accent-accent"
                        />
                        同时清除本机该账号的本地对话、记忆、附件与密钥
                      </label>
                    )}
                    <button
                      type="submit"
                      disabled={
                        deleting ||
                        deleteEmail.trim().toLowerCase() !== user.email.toLowerCase() ||
                        (hasPassword && !deletePassword)
                      }
                      className="rounded-lg border border-accent bg-accent/10 px-4 py-1.5 text-xs font-medium text-accent hover:bg-accent/15 disabled:opacity-50"
                    >
                      {deleting ? "注销中…" : "确认永久注销账号"}
                    </button>
                  </form>
                )}
              </div>
            )}
          </div>
        </section>
      )}

      {error && (
        <p role="alert" className="rounded-xl bg-hover px-3.5 py-2.5 text-xs text-accent">
          {error}
        </p>
      )}
    </div>
  );
}
