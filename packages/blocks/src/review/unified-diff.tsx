import { parseUnifiedDiff, type UnifiedDiffFile } from "@kipivo/protocol";
import { Button, ScrollArea } from "@kipivo/ui";
import { useEffect, useId, useMemo, useState, useSyncExternalStore } from "react";
import { CopyTextButton } from "../copy-text-button";
import { useMessages } from "../shared";
import { DiffFileTree } from "./diff-file-tree";
import { SplitLines, UnifiedLines, type LineSelection } from "./diff-lines";

const pageSize = 500;
const wideScreenQuery = "(min-width: 64rem)";
const isWideScreen = () => window.matchMedia(wideScreenQuery).matches;
const serverIsWide = () => false;
function subscribeToWidth(notify: () => void) {
  const media = window.matchMedia(wideScreenQuery);
  media.addEventListener("change", notify);
  return () => media.removeEventListener("change", notify);
}

type SelectLine = (line: LineSelection, extend: boolean) => void;

export function UnifiedDiff({
  content,
  onSelectLine,
  selectedFile,
  onSelectFile,
}: {
  content: string;
  onSelectLine?: SelectLine;
  selectedFile?: number;
  onSelectFile?: (index: number) => void;
}) {
  const { t } = useMessages();
  const files = useMemo(() => parseUnifiedDiff(content), [content]);
  const [selected, setSelected] = useState(0);
  const [preferSplit, setPreferSplit] = useState(false);
  const [collapsedPaths, setCollapsedPaths] = useState<ReadonlySet<string>>(new Set());
  const wide = useSyncExternalStore(subscribeToWidth, isWideScreen, serverIsWide);
  const requested = selectedFile ?? selected;
  const index = files[requested] ? requested : 0;
  const file = files[index];
  if (!file) return <p className="p-4 text-sm text-muted-foreground">{t("review.noChanges")}</p>;
  const path = file.newPath ?? file.oldPath;
  const fileKey = path ?? String(index);
  const expanded = !collapsedPaths.has(fileKey);
  return (
    <div>
      {wide && (
        <div
          role="group"
          aria-label={t("review.diffView")}
          className="flex flex-wrap justify-end gap-2 border-b border-border bg-card px-3 py-2"
        >
          <Button
            size="sm"
            variant={preferSplit ? "ghost" : "secondary"}
            aria-pressed={!preferSplit}
            onClick={() => setPreferSplit(false)}
          >
            {t("review.unified")}
          </Button>
          <Button
            size="sm"
            variant={preferSplit ? "secondary" : "ghost"}
            aria-pressed={preferSplit}
            onClick={() => setPreferSplit(true)}
          >
            {t("review.split")}
          </Button>
        </div>
      )}
      <div className="grid min-w-0 divide-y divide-border lg:grid-cols-[minmax(9rem,20%)_minmax(0,1fr)] lg:divide-x lg:divide-y-0">
        <DiffFileTree files={files} selected={index} onSelect={onSelectFile ?? setSelected} />
        <DiffFile
          key={fileKey}
          file={file}
          split={wide && preferSplit}
          expanded={expanded}
          onSelectLine={onSelectLine}
          onToggle={() =>
            setCollapsedPaths((previous) => {
              const next = new Set(previous);
              if (next.has(fileKey)) next.delete(fileKey);
              else next.add(fileKey);
              return next;
            })
          }
        />
      </div>
    </div>
  );
}

function DiffFile({
  file,
  split,
  expanded,
  onToggle,
  onSelectLine,
}: {
  file: UnifiedDiffFile;
  split: boolean;
  expanded: boolean;
  onToggle: () => void;
  onSelectLine?: SelectLine;
}) {
  const { t } = useMessages();
  const contentId = useId();
  const [page, setPage] = useState(0);
  const path = file.newPath ?? file.oldPath;
  const fileName = path ?? t("review.diff");
  const maxPage = Math.max(0, Math.ceil(file.lines.length / pageSize) - 1);
  const current = Math.min(page, maxPage);
  const offset = current * pageSize;
  const visible = useMemo(() => file.lines.slice(offset, offset + pageSize), [file, offset]);
  const [highlightModule, setHighlightModule] = useState<typeof import("./diff-highlight")>();
  useEffect(() => {
    let active = true;
    void import("./diff-highlight").then(
      (module) => {
        if (active) setHighlightModule(module);
      },
      () => {},
    );
    return () => {
      active = false;
    };
  }, []);
  const highlight = useMemo(
    () => highlightModule?.createDiffHighlighter(fileName),
    [highlightModule, fileName],
  );
  const Lines = split ? SplitLines : UnifiedLines;
  return (
    <section aria-label={fileName} className="min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/40 px-3 py-2">
        <h4 className="min-w-0 font-mono text-xs font-semibold wrap-anywhere" aria-live="polite">
          {file.oldPath && file.newPath && file.oldPath !== file.newPath
            ? `${file.oldPath} → ${file.newPath}`
            : fileName}
        </h4>
        <div className="flex flex-wrap items-center gap-1">
          {path && <CopyTextButton text={path} label={t("copy.filePath")} />}
          <Button
            size="sm"
            variant="ghost"
            aria-controls={contentId}
            aria-expanded={expanded}
            onClick={onToggle}
          >
            {t(expanded ? "review.collapseFile" : "review.expandFile")}
          </Button>
        </div>
      </div>
      <div id={contentId} hidden={!expanded}>
        {expanded && (
          <>
            <ScrollArea key={current} label={t("review.diff")} className="max-h-[28rem]">
              <Lines
                lines={visible}
                highlight={highlight}
                oldPath={file.oldPath}
                newPath={file.newPath}
                onSelectLine={onSelectLine}
              />
            </ScrollArea>
            {maxPage > 0 && (
              <nav
                aria-label={t("review.diff")}
                className="flex flex-wrap items-center justify-end gap-2 border-t border-border p-2"
              >
                <span role="status" className="font-mono text-xs text-muted-foreground">
                  {offset + 1}–{offset + visible.length} / {file.lines.length}
                </span>
                <Button size="sm" disabled={current === 0} onClick={() => setPage(current - 1)}>
                  {t("review.previousLines")}
                </Button>
                <Button
                  size="sm"
                  disabled={current >= maxPage}
                  onClick={() => setPage(current + 1)}
                >
                  {t("review.nextLines")}
                </Button>
              </nav>
            )}
          </>
        )}
      </div>
    </section>
  );
}
