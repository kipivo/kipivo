import { useState } from "react";
import { Account, type LoginSession } from "../../mygo.gen";

export function SessionList({ baseUrl, owner }: { baseUrl: string; owner: string }) {
  const [rows, setRows] = useState<LoginSession[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  async function refresh(id = "") {
    if (busy || (id && !window.confirm("退出所选登录会话？该设备将需要重新登录。"))) return;
    setBusy(true);
    setError(false);
    try {
      setRows(await Account.loginSessions(baseUrl, owner, id));
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="px-4 py-3 text-xs">
      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0">
          <p className="font-medium text-ink">登录会话</p>
          <p className="mt-0.5 text-[11px] text-secondary">查看当前账号在其他设备的登录状态</p>
        </div>
        <button
          type="button"
          className="shrink-0 rounded-lg border border-line bg-surface px-3 py-1.5 text-xs font-medium text-ink transition-colors hover:bg-hover disabled:opacity-50"
          disabled={busy}
          onClick={() => void refresh()}
        >
          {busy ? "正在检查…" : "查看登录会话"}
        </button>
      </div>
      {error && (
        <p role="alert" className="mt-2.5 text-[11px] text-accent">
          未能确认最新登录状态，请重新检查。
        </p>
      )}
      {rows.length > 0 && (
        <div className="mt-3 space-y-2 border-t border-line pt-3">
          {rows.map((row) => (
            <div
              key={row.id}
              className="flex items-center justify-between gap-3 rounded-lg bg-canvas px-3 py-2"
            >
              <span className="min-w-0">
                <span className="block truncate font-medium text-ink">
                  {row.device || "其他设备"} · {new Date(row.createdAt).toLocaleString()}
                </span>
                <span className="text-[11px] text-secondary">
                  {new Date(row.expiresAt).toLocaleDateString()} 到期
                </span>
              </span>
              {row.current ? (
                <span className="shrink-0 rounded-full border border-line bg-surface px-2 py-0.5 text-[11px] text-secondary">
                  本机
                </span>
              ) : (
                <button
                  disabled={busy || error}
                  type="button"
                  className="shrink-0 rounded-lg border border-line bg-surface px-2.5 py-1 text-xs text-accent hover:bg-hover disabled:opacity-50"
                  onClick={() => void refresh(row.id)}
                >
                  远程退出
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
