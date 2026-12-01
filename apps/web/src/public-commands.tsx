import * as m from "@kipivo/i18n/messages";
import type { Locale } from "@kipivo/i18n/runtime";
import { Button } from "@kipivo/ui";
import { useState } from "react";

export function PublicCommands({
  locale,
  origin = "https://next.kipivo.com",
}: {
  locale: Locale;
  origin?: string;
}) {
  const commands = `kipivo login --api ${origin}\nkipivo link\nkipivo daemon`;
  const [status, setStatus] = useState<"idle" | "copied" | "failed">("idle");

  async function copy() {
    try {
      await navigator.clipboard.writeText(commands);
      setStatus("copied");
    } catch {
      setStatus("failed");
    }
  }

  return (
    <div className="min-w-0 rounded-panel border border-line bg-panel">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-3 py-2">
        <span className="font-mono text-xs text-muted-foreground">CLI</span>
        <Button size="sm" variant="subtle" onClick={() => void copy()}>
          {m.publicCopyCommands({}, { locale })}
        </Button>
      </div>
      <pre className="overflow-x-auto px-3 py-3 font-mono text-xs leading-relaxed">
        <code>{commands}</code>
      </pre>
      {status !== "idle" && (
        <p role="status" className="px-3 pb-3 text-xs text-muted-foreground">
          {(status === "copied" ? m.publicCommandsCopied : m.publicCommandsCopyFailed)(
            {},
            { locale },
          )}
        </p>
      )}
    </div>
  );
}
