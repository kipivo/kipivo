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
    <section className="space-y-2 border-t border-line pt-3 text-xs">
      <button
        type="button"
        className="font-medium text-accent"
        disabled={busy}
        onClick={() => void refresh()}
      >
        {busy ? "正在检查…" : "查看登录会话"}
      </button>
      {error && <p role="alert">未能确认最新登录状态，请重新检查。</p>}
      {rows.map((row) => (
        <div key={row.id} className="flex items-center justify-between gap-2">
          <span>
            {row.device || "其他设备"} · {new Date(row.createdAt).toLocaleString()}
            <br />
            <span className="text-secondary">
              {new Date(row.expiresAt).toLocaleDateString()} 到期
            </span>
          </span>
          {row.current ? (
            "本机"
          ) : (
            <button
              disabled={busy || error}
              type="button"
              className="text-accent"
              onClick={() => void refresh(row.id)}
            >
              远程退出
            </button>
          )}
        </div>
      ))}
    </section>
  );
}
