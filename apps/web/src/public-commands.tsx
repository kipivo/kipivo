import * as m from "@kipivo/i18n/messages";
import type { Locale } from "@kipivo/i18n/runtime";
import { Button } from "@kipivo/ui";
import { ClipboardIcon, CommandLineIcon, Icon } from "@kipivo/ui/icons";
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
    <div className="min-w-0 overflow-hidden rounded-panel border border-border bg-card text-card-foreground">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted px-4 py-2.5">
        <span className="inline-flex items-center gap-2 text-sm font-semibold">
          <Icon icon={CommandLineIcon} size={18} aria-hidden />
          {m.publicTerminalLabel({}, { locale })}
        </span>
        <Button size="sm" variant="secondary" onClick={() => void copy()}>
          <Icon icon={ClipboardIcon} size={16} aria-hidden />
          {m.publicCopyCommands({}, { locale })}
        </Button>
      </div>
      <pre className="overflow-x-auto px-4 py-5 font-mono text-xs leading-7 sm:text-sm">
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
