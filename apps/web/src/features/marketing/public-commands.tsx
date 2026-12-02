import * as m from "@kipivo/i18n/messages";
import type { Locale } from "@kipivo/i18n/runtime";
import { Button } from "@kipivo/ui";
import { ClipboardIcon, CommandLineIcon, Icon } from "@kipivo/ui/icons";
import { useState } from "react";

type CommandMode = "runner" | "cli";

export function PublicCommands({
  locale,
  origin = "https://next.kipivo.com",
}: {
  locale: Locale;
  origin?: string;
}) {
  const [mode, setMode] = useState<CommandMode>("runner");
  const [status, setStatus] = useState<"idle" | "copied" | "failed">("idle");

  const runnerCommands = `kipivo login --api ${origin}\nkipivo link\nkipivo service install`;
  const cliCommands = `kipivo auth login --api ${origin}\nkipivo run "Add retry backoff" --watch\nkipivo runs diff <run-id>`;
  const commands = mode === "runner" ? runnerCommands : cliCommands;

  async function copy() {
    try {
      await navigator.clipboard.writeText(commands);
      setStatus("copied");
    } catch {
      setStatus("failed");
    }
  }

  return (
    <div className="min-w-0 overflow-hidden rounded-panel border border-border bg-card text-card-foreground shadow-card">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-sidebar px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-2 text-sm font-semibold">
            <Icon icon={CommandLineIcon} size={18} aria-hidden />
            {m.publicTerminalLabel({}, { locale })}
          </span>
          <div
            role="tablist"
            aria-label={m.publicTerminalLabel({}, { locale })}
            className="inline-flex rounded-control border border-border bg-background p-0.5 text-xs"
          >
            {(
              [
                ["runner", m.publicCommandsRunnerTab],
                ["cli", m.publicCommandsCliTab],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={mode === id}
                onClick={() => {
                  setMode(id);
                  setStatus("idle");
                }}
                className={`rounded-[6px] px-2.5 py-1 font-medium transition-colors ${
                  mode === id
                    ? "bg-card text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                {label({}, { locale })}
              </button>
            ))}
          </div>
        </div>
        <Button size="sm" variant="secondary" onClick={() => void copy()}>
          <Icon icon={ClipboardIcon} size={16} aria-hidden />
          {m.publicCopyCommands({}, { locale })}
        </Button>
      </div>
      <pre className="overflow-x-auto px-4 py-5 font-mono text-xs leading-7 sm:text-sm">
        <code>{commands}</code>
      </pre>
      {status !== "idle" && (
        <p role="status" className="px-4 pb-3 text-xs text-muted-foreground">
          {(status === "copied" ? m.publicCommandsCopied : m.publicCommandsCopyFailed)(
            {},
            { locale },
          )}
        </p>
      )}
    </div>
  );
}
