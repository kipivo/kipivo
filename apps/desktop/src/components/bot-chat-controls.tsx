import { useTranslations } from "@kipivo/i18n/desktop";
import { Button, ComposerInput } from "@kipivo/ui/web";
import { useState } from "react";
import type { FollowUp } from "../lib/bot-follow-up";

export function StopReply({ stop }: { stop: () => Promise<boolean> }) {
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

export function FollowUpEditor({
  value,
  onChange,
  requestId,
  model,
}: {
  value: FollowUp;
  onChange: (next: FollowUp) => void;
  requestId?: string;
  model?: string;
}) {
  const t = useTranslations();
  const queued = !!value.after;
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-2">
        <ComposerInput
          onSubmitText={() => {
            if (requestId && model && value.text.trim() && !queued)
              onChange({ text: value.text, after: requestId });
          }}
          autoFocus={!!requestId}
          rows={2}
          maxLength={8000}
          aria-label={t("studio.nextQuestion")}
          placeholder={t("studio.nextQuestion")}
          value={value.text}
          readOnly={queued}
          className="min-w-0 flex-1 resize-none rounded-md border border-border bg-background px-3 py-2 text-sm read-only:bg-muted"
          onChange={(e) => onChange({ text: e.target.value })}
        />
        {requestId && model ? (
          <Button
            type="button"
            size="sm"
            disabled={!value.text.trim()}
            variant="secondary"
            onClick={() => onChange({ text: value.text, after: queued ? undefined : requestId })}
          >
            {t(queued ? "studio.unqueue" : "studio.queue")}
          </Button>
        ) : (
          <Button type="button" size="sm" variant="ghost" onClick={() => onChange({ text: "" })}>
            {t("studio.discardNext")}
          </Button>
        )}
      </div>
      <p role="status" className="text-xs text-muted-foreground">
        {requestId && model
          ? t(queued ? "studio.queued" : "studio.queueNote", { name: model })
          : t("studio.notQueued")}
      </p>
    </div>
  );
}
