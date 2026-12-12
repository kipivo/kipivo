import type { CoreRpcClient } from "@kipivo/client";
import type { BotQuestion, BotTurn } from "@kipivo/protocol/domain";
import { useTranslations } from "@kipivo/i18n/desktop";
import { useState } from "react";

// UDS RPC buffers each response. Read a transient snapshot while the authoritative ask is pending.
export async function askWithProgress(
  rpc: CoreRpcClient,
  input: BotQuestion,
  onText: (text: string) => void,
) {
  let live = true;
  const { workspaceId, botId, requestId } = input;
  let timer: ReturnType<typeof setTimeout>;
  async function poll() {
    try {
      const text = await rpc.bots.progress({ workspaceId, botId, requestId });
      if (live && text) onText(text);
    } catch {
      /* A failed preview never retries the model request. */
    }
    if (live) timer = setTimeout(() => void poll(), 240);
  }
  timer = setTimeout(() => void poll(), 240);
  try {
    return await rpc.bots.ask(input);
  } finally {
    live = false;
    clearTimeout(timer);
    onText("");
  }
}

export function BotSource({
  rpc,
  turnId,
  index,
  scope,
  refInfo,
}: {
  rpc: CoreRpcClient;
  turnId: string;
  index: number;
  scope: Pick<BotQuestion, "workspaceId" | "botId">;
  refInfo: BotTurn["references"][number];
}) {
  const t = useTranslations();
  const [result, setResult] = useState<{ lines: string[]; startLine: number } | null>();
  const [busy, setBusy] = useState(false);
  async function toggle() {
    if (result) {
      setResult(undefined);
      return;
    }
    setBusy(true);
    try {
      setResult(await rpc.bots.source({ ...scope, turnId, index }));
    } catch {
      setResult(null);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="min-w-0">
      <button
        type="button"
        className="max-w-full break-all text-left underline underline-offset-2 hover:text-primary"
        disabled={busy}
        aria-expanded={!!result}
        onClick={() => void toggle()}
      >
        {refInfo.projectName} · {refInfo.path}:{refInfo.line}
      </button>
      {result === null && <p role="alert">{t("bot.sourceUnavailable")}</p>}
      {result && (
        <pre
          dir="ltr"
          className="mt-2 max-h-72 overflow-auto rounded-md bg-muted py-2 text-foreground"
        >
          {result.lines.map((line, i) => {
            const n = result.startLine + i;
            return (
              <code
                key={n}
                className={
                  n === refInfo.line
                    ? "block w-max min-w-full bg-primary/15 px-2"
                    : "block w-max min-w-full px-2"
                }
              >
                <span className="select-none text-muted-foreground">{String(n).padStart(5)} </span>
                {line}
              </code>
            );
          })}
        </pre>
      )}
    </div>
  );
}
