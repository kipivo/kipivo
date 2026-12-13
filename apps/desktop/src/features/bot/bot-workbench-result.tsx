import type { CoreRpcClient } from "@kipivo/client";
import type { BotDeskDetail, BotDeskEvent, BotDeskFile } from "@kipivo/protocol/domain";
import { useTranslations } from "@kipivo/i18n/desktop";
import { Button } from "@kipivo/ui/web";
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { decodePreview, encodeText, exportName } from "../../lib/bot-workbench";

export function TaskResult({
  rpc,
  userId,
  event,
  caption,
  onFollow,
  onRun,
}: {
  rpc: CoreRpcClient;
  userId: string;
  event: BotDeskEvent;
  caption: string;
  onRun: () => void;
  onFollow: (threadId: string) => void;
}) {
  const t = useTranslations();
  const [detail, setDetail] = useState<BotDeskDetail>();
  const [tab, setTab] = useState<"summary" | "files" | "diff">("summary");
  const [file, setFile] = useState<{ item: BotDeskFile; base64: string; text: string | null }>();
  const [message, setMessage] = useState<
    "fileFailed" | "resultError" | "success" | "exportFailed"
  >();
  const [busy, setBusy] = useState(false);
  const [reload, retry] = useState(0);
  const { botId, workspaceId, id: runId } = event;
  useEffect(() => {
    let live = true;
    setDetail(undefined);
    setMessage(undefined);
    setFile(undefined);
    void rpc.botWorkbench.result({ workspaceId, botId, runId }).then(
      (data) => {
        if (live) setDetail(data);
      },
      () => {
        if (live) setMessage("resultError");
      },
    );
    return () => {
      live = false;
    };
  }, [rpc, botId, workspaceId, runId, reload]);
  async function read(item: BotDeskFile) {
    setBusy(true);
    setMessage(undefined);
    setFile(undefined);
    try {
      const { base64 } = await rpc.botWorkbench.read({
        workspaceId,
        botId,
        runId,
        id: item.id,
        digest: item.digest,
        kind: item.kind,
      });
      setFile({ item, base64, text: decodePreview(base64) });
    } catch {
      setMessage("fileFailed");
    } finally {
      setBusy(false);
    }
  }
  const report = detail
    ? `# ${caption}\n\n${runId} · ${event.at} · ${event.state}\n\n${detail.summary || t("desk.noSummary")}\n\n${detail.files.map((f) => "- " + f.name).join("\n")}`
    : "";
  const text = tab === "summary" ? report : tab === "diff" ? detail?.diff : file?.text;
  const name = exportName(
    tab === "files"
      ? (file?.item.name ?? "")
      : "kipivo-" + runId + (tab === "diff" ? ".patch" : ".md"),
  );
  async function save() {
    setMessage(undefined);
    setBusy(true);
    try {
      const current = await rpc.botWorkbench.result({ workspaceId, botId, runId });
      if (!detail || current.digest !== detail.digest || current.summary !== detail.summary) {
        setMessage("fileFailed");
        return;
      }
      const base64 = tab === "files" ? file?.base64 : encodeText(text ?? "");
      if (
        base64 !== undefined &&
        (await invoke<boolean>("kipivo_export_result", { userId, name, base64 }))
      )
        setMessage("success");
    } catch {
      setMessage("exportFailed");
    } finally {
      setBusy(false);
    }
  }
  return (
    <article className="min-w-0 space-y-4">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <h3 className="font-medium break-all">{caption}</h3>
          <div className="font-mono text-xs text-muted-foreground">{runId}</div>
        </div>
        <div className="flex gap-1">
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => retry((n) => n + 1)}>
            {t("desk.refresh")}
          </Button>
          <Button size="sm" variant="secondary" onClick={onRun}>
            {t("desk.review")}
          </Button>
        </div>
      </header>
      {detail && (
        <>
          <section className="space-y-2 rounded-lg border border-border p-3 text-xs">
            <strong>{t("preview.recovery")}</strong>
            <p>
              {[
                detail.recovery.model,
                detail.recovery.checkpoint &&
                  t("preview.checkpoint", { sha: detail.recovery.checkpoint }),
                t("preview.decisions", detail.recovery),
              ]
                .filter(Boolean)
                .join(" · ")}
            </p>
            <p>{detail.recovery.guarded ? t("preview.guarded") : t("preview.followHelp")}</p>
            {detail.recovery.threadId && event.projectId && (
              <Button
                size="sm"
                variant="secondary"
                onClick={() => onFollow(detail.recovery.threadId!)}
              >
                {t("preview.follow")}
              </Button>
            )}
          </section>
          <div className="flex flex-wrap items-center gap-1 border-b border-border pb-2">
            {(["summary", "files", "diff"] as const).map((key) => (
              <Button
                size="sm"
                variant={tab === key ? "secondary" : "ghost"}
                key={key}
                aria-pressed={tab === key}
                disabled={busy}
                onClick={() => {
                  setTab(key);
                  setMessage(undefined);
                }}
              >
                {t(`desk.${key}`)}
                {key === "files" ? ` (${detail.files.length})` : ""}
              </Button>
            ))}
            <Button
              className="ml-auto"
              size="sm"
              disabled={busy || (tab === "files" ? !file : !text)}
              onClick={() => void save()}
            >
              {t("desk.export")}
            </Button>
          </div>
          {tab === "files" && (
            <div className="space-y-1">
              {!detail.files.length ? (
                <p>{t("desk.noFiles")}</p>
              ) : (
                <p className="text-xs text-muted-foreground">{t("desk.fileLimit")}</p>
              )}
              <div className="max-h-44 overflow-y-auto">
                {detail.files.map((item) => (
                  <button
                    disabled={busy}
                    type="button"
                    key={item.kind + item.id + item.name}
                    onClick={() => void read(item)}
                    aria-pressed={item === file?.item}
                    className="flex w-full items-center justify-between gap-3 rounded px-2 py-1.5 text-left hover:bg-muted aria-pressed:bg-muted"
                  >
                    <span className="break-all">{item.name}</span>
                    <span className="text-xs text-muted-foreground">
                      {item.type}
                      {item.size === null ? "" : ` · ${item.size} B`}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}
          {tab === "diff" && !text && (
            <p>{t(detail.diff === null ? "desk.noDiff" : "desk.noChanges")}</p>
          )}
          {tab === "files" && file?.text === null && <p>{t("desk.binary")}</p>}
          {!!text && (
            <pre className="max-h-[49vh] overflow-auto rounded-md border border-border bg-muted/30 p-3 font-mono text-xs leading-relaxed break-all whitespace-pre-wrap">
              {text.slice(0, 131072)}
            </pre>
          )}
          {text && text.length > 131072 && <p>{t("desk.truncated")}</p>}
        </>
      )}
      {(busy || (!detail && !message)) && <p>{t("bot.wait")}</p>}
      {message && (
        <p role="status" className="text-sm">
          {t(`desk.${message}`)}
        </p>
      )}
    </article>
  );
}
