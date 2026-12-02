import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import type { KipivoClient } from "@kipivo/client/react";
import type { RpcOutput } from "@kipivo/protocol";
import { Button, Input, ScrollArea } from "@kipivo/ui";
import { useMemo, useState } from "react";
import { saveDownloadedFile } from "../attachments";
import { useAction } from "../shared";
import {
  highlightTerminal,
  matchingTerminalPages,
  terminalPages,
  terminalPageSearchContext,
  type TerminalSpan,
} from "./terminal-text";

type Artifact = RpcOutput["runs"]["listArtifacts"][number];
type FileClient = KipivoClient["files"];

const colors = [
  "text-foreground",
  "text-red-700 dark:text-red-300",
  "text-green-700 dark:text-green-300",
  "text-amber-700 dark:text-amber-300",
  "text-blue-700 dark:text-blue-300",
  "text-purple-700 dark:text-purple-300",
  "text-cyan-700 dark:text-cyan-300",
  "text-muted-foreground",
  "text-muted-foreground",
  "text-red-700 dark:text-red-300",
  "text-green-700 dark:text-green-300",
  "text-amber-700 dark:text-amber-300",
  "text-blue-700 dark:text-blue-300",
  "text-purple-700 dark:text-purple-300",
  "text-cyan-700 dark:text-cyan-300",
  "text-foreground",
] as const;

export function TerminalText({
  spans,
  search = "",
  context,
}: {
  spans: readonly TerminalSpan[];
  search?: string;
  context?: { before: string; after: string };
}) {
  const highlighted = useMemo(
    () => highlightTerminal(spans, search, context),
    [spans, search, context],
  );
  return (
    <pre className="min-w-max p-3 font-mono text-xs leading-relaxed">
      {highlighted.map(({ text, color, bold, match }, index) => {
        const style = `${color === undefined ? "" : (colors[color] ?? "")} ${bold ? "font-semibold" : ""}`;
        return match ? (
          <mark key={index} className={`bg-warning-soft ${style}`}>
            {text}
          </mark>
        ) : (
          <span key={index} className={style}>
            {text}
          </span>
        );
      })}
    </pre>
  );
}

export function RawTerminal({ artifact, files }: { artifact: Artifact; files?: FileClient }) {
  const { t } = useLocale();
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const download = useAction();
  const document = useMemo(() => terminalPages(artifact.content), [artifact.content]);
  const matching = useMemo(() => matchingTerminalPages(document, query), [document, query]);
  const selected = Math.max(0, matching.indexOf(page));
  const current = matching[selected];
  const visible = current === undefined ? undefined : document.pages[current];
  const context = useMemo(
    () => (visible ? terminalPageSearchContext(document.text, visible, query) : undefined),
    [document.text, visible, query],
  );
  const searching = !!query.trim();
  const canDownload = artifact.fileId ? !!files : !artifact.truncated;
  return (
    <div className="grid min-w-0 gap-3">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <label className="grid flex-1 gap-1 text-xs font-semibold">
          {t(m.timelineSearchLog)}
          <Input
            size="sm"
            type="search"
            maxLength={120}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        {canDownload && (
          <Button
            size="sm"
            disabled={download.pending}
            onClick={() =>
              void download.perform(async () => {
                const blob =
                  artifact.fileId && files
                    ? await (await files.download(artifact.fileId)).blob()
                    : new Blob([artifact.content], { type: "text/plain;charset=utf-8" });
                saveDownloadedFile(blob, "terminal.log");
              })
            }
          >
            {t(m.timelineDownloadLog)}
          </Button>
        )}
      </div>
      {artifact.truncated && (
        <p className="text-xs text-muted-foreground">{t(m.timelineTruncatedLog)}</p>
      )}
      {download.error !== null && (
        <p role="alert" className="text-sm text-destructive">
          {t(m.timelineLoadLogFailed)}
        </p>
      )}
      {visible ? (
        <>
          <ScrollArea
            key={current}
            label={t(m.timelineRawLog)}
            className="max-h-[28rem] rounded-control border border-border bg-muted"
          >
            <TerminalText spans={visible.spans} search={query} context={context} />
          </ScrollArea>
          {document.pages.length > 1 && (
            <nav
              aria-label={t(m.timelineRawLog)}
              className="flex flex-wrap items-center justify-end gap-2"
            >
              <span role="status" className="font-mono text-xs text-muted-foreground">
                {current! + 1} / {document.pages.length}
              </span>
              <Button
                size="sm"
                disabled={selected === 0}
                onClick={() => setPage(matching[selected - 1]!)}
              >
                {t(searching ? m.timelinePreviousMatch : m.reviewPreviousLines)}
              </Button>
              <Button
                size="sm"
                disabled={selected >= matching.length - 1}
                onClick={() => setPage(matching[selected + 1]!)}
              >
                {t(searching ? m.timelineNextMatch : m.reviewNextLines)}
              </Button>
            </nav>
          )}
        </>
      ) : (
        <p role="status" className="text-sm text-muted-foreground">
          {t(document.pages.length ? m.timelineNoMatches : m.timelineNoRawLog)}
        </p>
      )}
    </div>
  );
}
