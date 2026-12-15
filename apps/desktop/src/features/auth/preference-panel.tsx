import { useCallback, useEffect, useRef, useState } from "react";
import { Account, type PreferenceResult, type SyncedPreferences } from "../../mygo.gen";
import { normalizeAuthError } from "./client";
import { selectTheme } from "../../theme";

type Action = "refresh" | "put" | "delete" | "server" | "local";
type Props = { native: boolean; baseUrl: string; accountId: string; onExpired: () => void };
const labels: Record<string, string> = { light: "浅色", dark: "深色", system: "跟随系统" };
const button =
  "rounded-lg border border-line bg-surface px-3 py-1.5 text-xs font-medium text-ink transition-colors hover:bg-hover disabled:opacity-50";

// Browser previews keep same-origin cookies and submit directly. The native
// bridge persists each choice before it tries the network.
async function webPreference(
  action: Action,
  theme: string,
  revision: number,
): Promise<PreferenceResult> {
  const write = action === "put" || action === "delete";
  const res = await fetch("/api/sync/preferences", {
    method: action === "put" ? "PUT" : action === "delete" ? "DELETE" : "GET",
    credentials: "include",
    ...(write
      ? {
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            theme: action === "put" ? theme : undefined,
            expectedRevision: revision,
          }),
        }
      : {}),
  });
  const result = { offline: false, conflict: false, signedOut: res.status === 401 };
  if (result.signedOut) return result;
  if (res.status === 409) {
    const { current } = (await res.json()) as { current: SyncedPreferences };
    return { ...result, confirmed: current, conflict: true };
  }
  if (!res.ok) throw new Error("同步失败，请重试");
  return { ...result, confirmed: (await res.json()) as SyncedPreferences };
}

export function PreferencePanel({ native, baseUrl, accountId, onExpired }: Props) {
  const [confirmed, setConfirmed] = useState<SyncedPreferences>();
  const [theme, setTheme] = useState("system");
  const [result, setResult] = useState<PreferenceResult>();
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(true);
  const request = useRef(0);
  const pending = result?.pending;
  const sync = useCallback(
    async (action: Action, value = "system", revision = 0, operationId?: string) => {
      const seq = ++request.current;

      try {
        const next = native
          ? await Account.syncPreferences({
              action,
              baseUrl,
              accountId,
              expectedRevision: revision,
              theme: value,
              operationId,
            })
          : await webPreference(action, value, revision);
        if (seq !== request.current) return;
        setNotice("");
        if (next.signedOut) {
          onExpired();
          return;
        }
        setResult(next);
        if (next.confirmed) {
          setConfirmed(next.confirmed);
          if (!next.conflict) setTheme(next.confirmed.theme);
          if (!next.conflict && action !== "refresh")
            setNotice(next.confirmed.synced ? "已保存云端主题" : "已清除云端偏好，本机设置不变");
        }
      } catch (error) {
        if (seq === request.current) setNotice(normalizeAuthError(error));
      } finally {
        if (seq === request.current) setBusy(false);
      }
    },
    [accountId, baseUrl, native, onExpired],
  );

  const invalidate = useCallback(() => {
    request.current++;
  }, []);
  useEffect(() => {
    // Defer replay until the account view survives the initial mount and cleanup.
    const timer = window.setTimeout(() => void sync("refresh"), 0);
    return () => {
      window.clearTimeout(timer);
      invalidate();
    };
  }, [sync, invalidate]);

  function submit(...args: Parameters<typeof sync>) {
    setBusy(true);
    void sync(...args);
  }

  useEffect(() => {
    if (!native || busy || !result?.offline) return;
    const retry = () => void sync("refresh");
    window.addEventListener("online", retry);
    const timer = pending ? window.setTimeout(retry, 30000) : undefined;
    return () => {
      window.removeEventListener("online", retry);
      window.clearTimeout(timer);
    };
  }, [native, busy, pending, result, sync]);

  const revision = confirmed?.revision ?? 0;
  return (
    <section
      aria-label="云端偏好同步"
      className="divide-y divide-line rounded-xl border border-line bg-surface text-xs"
    >
      <div className="flex items-center justify-between gap-4 px-4 py-3">
        <div className="min-w-0">
          <p className="font-medium text-ink">外观主题同步</p>
          <p className="mt-0.5 text-[11px] text-secondary">
            仅同步界面外观主题，不影响本地对话数据
          </p>
        </div>
        <output className="shrink-0 rounded-full border border-line bg-canvas px-2.5 py-0.5 text-[11px] text-secondary">
          {busy
            ? "处理中…"
            : result?.conflict
              ? "有冲突"
              : pending
                ? "待同步"
                : result?.offline
                  ? "离线"
                  : confirmed?.synced
                    ? "已同步 · v" + revision
                    : "未同步"}
        </output>
      </div>

      <div className="space-y-3 px-4 py-3">
        {pending ? (
          <div className="space-y-2.5">
            <p className="text-ink">
              本机待提交 ·{" "}
              {pending.kind === "delete" ? "清除云端" : labels[pending.theme ?? "system"]}
            </p>
            {result?.conflict && confirmed ? (
              <>
                <p className="text-secondary">
                  云端 · {confirmed.synced ? labels[confirmed.theme] : "已清除"} · v{revision}
                </p>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    className={button}
                    onClick={() => submit("server", "system", revision, pending.operationId)}
                  >
                    保留云端
                  </button>
                  {(pending.kind !== "delete" || confirmed.synced) && (
                    <button
                      type="button"
                      disabled={busy}
                      className={button}
                      onClick={() => submit("local", "system", revision, pending.operationId)}
                    >
                      使用本机更改
                    </button>
                  )}
                </div>
              </>
            ) : (
              <p className="text-[11px] text-secondary">已保存在本机，联网后重试。</p>
            )}
          </div>
        ) : (
          <div className="space-y-2.5">
            {result?.conflict && confirmed && (
              <output className="block text-[11px] text-accent">
                云端已更新为{confirmed.synced ? labels[confirmed.theme] : "未同步"}
                。请选择主题后再提交，或重新载入。
              </output>
            )}
            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="选择要同步的外观主题"
                value={theme}
                disabled={busy || !confirmed}
                onChange={(e) => setTheme(e.target.value)}
                className="min-w-36 rounded-lg border border-line bg-canvas px-3 py-1.5 text-xs text-ink outline-none focus:border-ink/40 disabled:opacity-50"
              >
                <option value="system">跟随系统</option>
                <option value="light">浅色</option>
                <option value="dark">深色</option>
              </select>
              <button
                type="button"
                className="rounded-lg bg-ink px-3 py-1.5 text-xs font-medium text-canvas hover:opacity-90 disabled:opacity-50"
                disabled={busy || !confirmed}
                onClick={() => submit("put", theme, revision)}
              >
                同步
              </button>
              {confirmed?.synced && (
                <button
                  type="button"
                  className={button}
                  disabled={busy}
                  onClick={() => submit("delete", theme, revision)}
                >
                  清除云端
                </button>
              )}
              {confirmed?.synced && (
                <button
                  type="button"
                  className={button}
                  disabled={busy}
                  onClick={() => {
                    selectTheme(confirmed.theme);
                    setNotice("已在本机应用云端主题");
                  }}
                >
                  应用云端主题
                </button>
              )}
              <button
                type="button"
                className={button}
                disabled={busy}
                onClick={() => submit("refresh")}
              >
                {result?.offline ? "重试同步" : "重新载入"}
              </button>
            </div>
          </div>
        )}
        {pending && (
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className={button}
              disabled={busy}
              onClick={() => submit("refresh")}
            >
              重试同步
            </button>
          </div>
        )}
        {notice && <output className="block text-[11px] text-secondary">{notice}</output>}
      </div>
    </section>
  );
}
