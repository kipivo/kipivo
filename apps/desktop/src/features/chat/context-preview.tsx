import { useState } from "react";
import { Chat, type ContextPreview as Preview } from "../../mygo.gen";
export function ContextPreview({
  id,
  providerId,
  modelId,
  draft,
}: {
  id: string;
  providerId: string;
  modelId: string;
  draft: string;
}) {
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  async function show() {
    if (preview) {
      setPreview(null);
      return;
    }
    setBusy(true);
    setError(false);
    try {
      setPreview(await Chat.previewContext(id, providerId, modelId, draft));
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div>
      <button
        type="button"
        disabled={busy}
        className="rounded-full px-2 py-1 text-xs hover:bg-hover"
        onClick={() => void show()}
      >
        {preview ? "收起上下文" : "上下文"}
      </button>
      {(preview || error) && (
        <div className="absolute inset-x-0 bottom-full z-20 max-h-[35dvh] overflow-auto rounded-xl border border-line bg-surface p-3 text-xs shadow-lg">
          {preview ? (
            <>
              <strong>
                预计 {preview.estimatedTokens} / {preview.window} Token
              </strong>{" "}
              · 保留 {preview.retained} 条历史，省略 {preview.omitted} 条
              <p className="mt-2 whitespace-pre-wrap wrap-anywhere">
                {preview.instructions || "未添加指令、记忆或附件"}
              </p>
            </>
          ) : (
            <button onClick={() => setError(false)}>
              无法预览，请检查模型、附件或上下文长度。关闭
            </button>
          )}
        </div>
      )}
    </div>
  );
}
