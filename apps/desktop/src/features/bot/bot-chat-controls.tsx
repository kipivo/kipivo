import { useTranslations } from "@kipivo/i18n/desktop";
import { AgentComposer, Button } from "@kipivo/ui/web";
import { useEffect, useRef, useState, type ComponentProps } from "react";
import type { FollowUp, FollowUpChange } from "../../lib/bot-follow-up";

// AgentComposer disables its built-in stop button when the editor is locked.
// A queued follow-up and the floating window must still allow cancellation.
function StopReply({ stop }: { stop: () => Promise<boolean> }) {
  const t = useTranslations();
  const [state, setState] = useState<"stopping" | "unconfirmed">();
  async function request() {
    setState("stopping");
    try {
      // The ask response decides whether a completed answer or a cancellation wins.
      if (!(await stop())) setState("unconfirmed");
    } catch {
      setState("unconfirmed");
    }
  }
  return (
    <div className="flex shrink-0 flex-col items-end gap-1">
      <Button
        type="button"
        variant="secondary"
        size="sm"
        disabled={state === "stopping"}
        onClick={() => void request()}
      >
        {t(state === "stopping" ? "studio.stopping" : "studio.stop")}
      </Button>
      {state === "unconfirmed" && (
        <span role="status" className="max-w-44 text-xs text-muted-foreground">
          {t("studio.stopPending")}
        </span>
      )}
    </div>
  );
}

type Delivery = {
  requestId: string;
  stop: () => Promise<boolean>;
};

type BotComposerProps = Pick<
  ComponentProps<typeof AgentComposer>,
  "inputRef" | "value" | "onValueChange" | "disabled" | "sendDisabled" | "actions" | "error"
> & {
  onSend: () => Promise<boolean>;
  pending?: Delivery;
};

export function BotComposer({ pending, actions, ...props }: BotComposerProps) {
  const t = useTranslations();
  return (
    <AgentComposer
      {...props}
      className="p-2 text-sm"
      placeholder={t("bot.prompt")}
      maxLength={8000}
      loading={!!pending}
      actions={
        <>
          {actions}
          {pending && <StopReply key={pending.requestId} stop={pending.stop} />}
        </>
      }
    />
  );
}

export function FollowUpEditor({
  value,
  onChange,
  pending,
}: {
  value: FollowUp;
  onChange: (change: FollowUpChange) => void;
  pending?: Delivery & { model?: string };
}) {
  const t = useTranslations();
  const input = useRef<HTMLTextAreaElement>(null);
  const queued = !!value.after;
  const model = pending?.model;
  const requestId = pending?.requestId;
  useEffect(() => {
    if (requestId && !queued) input.current?.focus();
  }, [requestId, queued]);
  return (
    <div className="space-y-1.5">
      <AgentComposer
        className="p-2 text-sm"
        loading
        inputRef={input}
        maxLength={8000}
        placeholder={t("studio.nextQuestion")}
        value={value.text}
        disabled={queued}
        onValueChange={(text) => onChange({ type: "edit", text })}
        onSend={() => false}
        onQueue={
          pending && model && !queued
            ? () => onChange({ type: "queue", requestId: pending.requestId })
            : undefined
        }
        actions={
          <>
            {queued ? (
              <Button size="sm" variant="secondary" onClick={() => onChange({ type: "unqueue" })}>
                {t("studio.unqueue")}
              </Button>
            ) : !model ? (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => onChange({ type: "edit", text: "" })}
              >
                {t("studio.discardNext")}
              </Button>
            ) : null}
            {pending && <StopReply key={pending.requestId} stop={pending.stop} />}
          </>
        }
      />
      <p role="status" className="text-xs text-muted-foreground">
        {model
          ? t(queued ? "studio.queued" : "studio.queueNote", { name: model })
          : t("studio.notQueued")}
      </p>
    </div>
  );
}
