import { Button } from "@kipivo/ui";
import { useRef, useState } from "react";
import { useHost } from "./host";
import { useMessages } from "./shared";

export function CopyTextButton({ text, label }: { text: string; label: string }) {
  const { copyText } = useHost();
  const { t } = useMessages();
  const lock = useRef(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ text: string; status: "copied" | "failed" }>();
  if (!copyText) return null;
  const feedback =
    !busy && result?.text === text
      ? t(result.status === "copied" ? "copy.succeeded" : "copy.failed")
      : "";
  return (
    <span className="inline-flex items-center gap-2">
      <Button
        size="sm"
        variant="ghost"
        aria-disabled={busy}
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
        {label}
      </Button>
      <span role="status" className="text-xs text-muted-foreground">
        {feedback}
      </span>
    </span>
  );
}
