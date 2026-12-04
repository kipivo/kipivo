import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { Button } from "@kipivo/ui";
import { ClipboardIcon, Icon, Tick02Icon } from "@kipivo/ui/icons";
import { useRef, useState } from "react";
import { useRenderHost } from "./render-host";

export function CopyTextButton({
  text,
  label,
  iconOnly = false,
}: {
  text: string;
  label: string;
  iconOnly?: boolean;
}) {
  const { copyText } = useRenderHost();
  const { t } = useLocale();
  const lock = useRef(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ text: string; status: "copied" | "failed" }>();
  if (!copyText) return null;
  const copied = !busy && result?.text === text && result.status === "copied";
  const feedback =
    !busy && result?.text === text
      ? t(result.status === "copied" ? m.copySucceeded : m.copyFailed)
      : "";
  return (
    <span
      className={
        iconOnly
          ? "relative inline-flex shrink-0 items-center"
          : "relative inline-flex items-center gap-2"
      }
    >
      <Button
        size="sm"
        variant="ghost"
        aria-disabled={busy}
        aria-label={iconOnly ? label : undefined}
        title={iconOnly ? feedback || label : undefined}
        className={
          iconOnly
            ? `size-6 px-0 ${copied ? "text-success" : "text-muted-foreground hover:text-foreground"}`
            : undefined
        }
        onClick={async () => {
          if (lock.current) return;
          lock.current = true;
          setBusy(true);
          try {
            await copyText(text);
            setResult({ text, status: "copied" });
          } catch {
            setResult({ text, status: "failed" });
          } finally {
            lock.current = false;
            setBusy(false);
          }
        }}
      >
        {iconOnly ? (
          <Icon icon={copied ? Tick02Icon : ClipboardIcon} size={13} aria-hidden />
        ) : (
          label
        )}
      </Button>
      <span role="status" className={iconOnly ? "sr-only" : "text-xs text-muted-foreground"}>
        {feedback}
      </span>
    </span>
  );
}
