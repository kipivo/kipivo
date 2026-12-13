import type { CoreRpcClient } from "@kipivo/client";
import type { Bot, Run } from "@kipivo/protocol/domain";
import { useTranslations } from "@kipivo/i18n/desktop";
import { Button } from "@kipivo/ui/web";
import { invoke } from "@tauri-apps/api/core";
import { useRef, useState } from "react";
import { reviewRequest, reviewableLinks } from "../../lib/bot-handoff";
import { saveFloatingThread } from "../../lib/bot-drafts";
import type { ChatModel } from "../../lib/bot-chat-model";
import { botRequestError } from "../../lib/bot-request-error";

export type SendDirective = (
  run: Run,
  message: string,
  mode: "queue" | "interrupt",
) => Promise<boolean>;
const field = "w-full rounded-md border border-border bg-background p-2 text-sm";
export function SteerTask({ run, send }: { run: Run; send: SendDirective }) {
  const t = useTranslations();
  const [text, setText] = useState("");
  const [state, setState] = useState<"busy" | "queue" | "interrupt" | "error">();
  async function dispatch(mode: "queue" | "interrupt") {
    if (!text.trim() || state === "busy") return;
    setState("busy");
    try {
      if (!(await send(run, text.trim(), mode))) throw Error();
      setText("");
      setState(mode);
    } catch {
      setState("error");
    }
  }
  return (
    <details>
      <summary className="cursor-pointer text-xs font-medium">{t("assist.steer")}</summary>
      <div className="mt-2 space-y-2">
        <textarea
          rows={2}
          maxLength={4000}
          value={text}
          className={field}
          disabled={state === "busy"}
          aria-label={t("assist.steer")}
          placeholder={t("assist.directive")}
          onChange={(e) => {
            setText(e.target.value);
            setState(undefined);
          }}
        />
        <p className="text-xs text-muted-foreground">{t("assist.steerHelp")}</p>
        <div className="flex gap-2">
          {(["queue", "interrupt"] as const).map((mode) => (
            <Button
              key={mode}
              size="sm"
              variant="secondary"
              disabled={state === "busy" || !text.trim()}
              onClick={() => void dispatch(mode)}
            >
              {t(`assist.${mode}`)}
            </Button>
          ))}
        </div>
        {state === "error" ? (
          <p role="alert">{t("preview.unconfirmed")}</p>
        ) : (
          state && state !== "busy" && <p role="status">{t("preview.received")}</p>
        )}
      </div>
    </details>
  );
}

export function ReplyActions({
  rpc,
  userId,
  botId,
  bots,
  models,
  text,
  summary,
  busy,
  onOpen,
  onAdopt,
  onLink,
}: {
  rpc: CoreRpcClient;
  userId: string;
  botId: string;
  bots: Bot[];
  models: ChatModel[];
  text: string;
  summary?: string;
  busy: boolean;
  onOpen: (bot: Bot, thread: string) => void;
  onAdopt?: (text: string) => void;
  onLink: (url: string) => void;
}) {
  const t = useTranslations();
  const [panel, setPanel] = useState<"edit" | "review">();
  const [targetId, setTargetId] = useState("");
  const [material, setMaterial] = useState("");
  const [instructions, setInstructions] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const [result, setResult] = useState<{ bot: Bot; thread: string; answer: string }>();
  const [saved, setSaved] = useState<"opened" | "saved">();
  const request = useRef<{ key: string; id: string } | undefined>(undefined);
  const choices = bots.filter((b) => b.id !== botId && !b.disabled);
  const target = choices.find((b) => b.id === targetId);
  const model = models.find((m) => m.name === target?.modelProfile);
  const question = instructions.trim() + "\n\n" + t("assist.material") + "\n" + material.trim();
  function open(next: "review" | "edit") {
    setPanel(next);
    setError(undefined);
    setSaved(undefined);
    setMaterial(next === "edit" ? text : text.slice(0, 7000));
    setInstructions(t("assist.reviewPrompt"));
    setTargetId("");
    setResult(undefined);
  }
  async function review() {
    if (!target || !model || pending || busy) return;
    const key = JSON.stringify([target.id, model.modelRevision, question]);
    if (request.current?.key !== key) request.current = { key, id: crypto.randomUUID() };
    setPending(true);
    setError(undefined);
    try {
      const turn = await rpc.bots.ask(reviewRequest(target, model, request.current.id, question));
      try {
        saveFloatingThread(localStorage, userId, target.id, turn.threadId, model.modelRevision);
      } catch {
        /* optional local preference */
      }
      setResult({ bot: target, thread: turn.threadId, answer: turn.answer });
      request.current = undefined;
    } catch (e) {
      setError(t(botRequestError(e) ?? "bot.error"));
    } finally {
      setPending(false);
    }
  }
  async function edit() {
    setPending(true);
    setError(undefined);
    try {
      const status = await invoke<"opened" | "saved" | "cancelled">("kipivo_edit_reply", {
        userId,
        text: material,
      });
      if (status !== "cancelled") setSaved(status);
    } catch {
      setError(t("assist.editFailed"));
    } finally {
      setPending(false);
    }
  }
  const links = reviewableLinks(text);
  if (!panel)
    return (
      <div className="flex flex-wrap gap-3 text-xs text-muted-foreground">
        {links.length > 0 && (
          <select
            aria-label={t("assist.reviewLink")}
            className="max-w-60 truncate bg-background"
            value=""
            disabled={busy}
            onChange={(e) => {
              if (links.includes(e.target.value)) onLink(e.target.value);
            }}
          >
            <option value="" disabled>
              {t("assist.reviewLink")}
            </option>
            {links.map((link) => (
              <option key={link} value={link}>
                {link}
              </option>
            ))}
          </select>
        )}
        {choices.length > 0 && (
          <button
            type="button"
            disabled={busy}
            className="hover:text-foreground"
            onClick={() => open("review")}
          >
            {t("assist.handoff")}
          </button>
        )}
        {typeof window !== "undefined" && "__TAURI_INTERNALS__" in window && (
          <button
            type="button"
            disabled={busy}
            className="hover:text-foreground"
            onClick={() => open("edit")}
          >
            {t("assist.edit")}
          </button>
        )}
      </div>
    );
  return (
    <section className="space-y-2 rounded-lg border border-border p-3 text-xs">
      <div className="flex items-center justify-between">
        <strong>{t(panel === "edit" ? "assist.edit" : "assist.handoff")}</strong>
        <Button size="sm" variant="ghost" disabled={pending} onClick={() => setPanel(undefined)}>
          {t("settings.close")}
        </Button>
      </div>
      {result ? (
        <>
          <p className="max-h-60 overflow-auto text-sm whitespace-pre-wrap [overflow-wrap:anywhere]">
            {result.answer}
          </p>
          <Button size="sm" disabled={busy} onClick={() => onOpen(result.bot, result.thread)}>
            {t("assist.openReview", { name: result.bot.name })}
          </Button>
          {onAdopt && (
            <Button
              size="sm"
              variant="secondary"
              disabled={busy}
              onClick={() => {
                onAdopt(result.answer);
                setPanel(undefined);
              }}
            >
              {t("preview.adopt")}
            </Button>
          )}
        </>
      ) : (
        <fieldset className="space-y-2" disabled={pending || busy}>
          {panel === "review" && (
            <>
              <select
                className={field}
                aria-label={t("assist.choose")}
                value={targetId}
                onChange={(e) => setTargetId(e.target.value)}
              >
                <option value="">{t("assist.choose")}</option>
                {choices.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name} · {b.id.slice(-6)} · {b.modelProfile}
                  </option>
                ))}
              </select>
              {target && (
                <p className="break-all">
                  {model
                    ? [model.name, model.modelId, model.origin].join(" · ")
                    : t("studio.unavailable")}
                </p>
              )}
              <p>{t("assist.shareHelp")}</p>
              <textarea
                className={field}
                value={instructions}
                aria-label={t("assist.instructions")}
                rows={2}
                maxLength={700}
                onChange={(e) => setInstructions(e.target.value)}
              />
            </>
          )}
          {summary && (
            <div className="flex gap-2">
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setMaterial(panel === "edit" ? text : text.slice(0, 7000))}
              >
                {t("assist.useAnswer")}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setMaterial(panel === "edit" ? summary : summary.slice(0, 7000))}
              >
                {t("assist.useSummary")}
              </Button>
            </div>
          )}
          <textarea
            className={field}
            rows={5}
            aria-label={t("assist.material")}
            value={material}
            maxLength={panel === "edit" ? 12000 : 7000}
            onChange={(e) => {
              setMaterial(e.target.value);
              setSaved(undefined);
            }}
          />
          {panel === "review" ? (
            <>
              <p>{t("assist.limit")}</p>
              <Button
                size="sm"
                disabled={
                  !model || !instructions.trim() || !material.trim() || question.length > 8000
                }
                onClick={() => void review()}
              >
                {t(pending ? "bot.wait" : "assist.send")}
              </Button>
            </>
          ) : (
            <>
              <p>{t("assist.editHelp")}</p>
              <Button
                size="sm"
                disabled={!material.trim() || material.length > 12000}
                onClick={() => void edit()}
              >
                {t("assist.openEditor")}
              </Button>
              {saved && <p role="status">{t(`assist.${saved}`)}</p>}
            </>
          )}
        </fieldset>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
