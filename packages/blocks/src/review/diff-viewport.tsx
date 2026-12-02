import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import type { UnifiedDiffFile } from "@kipivo/protocol";
import { Button, ScrollArea } from "@kipivo/ui";
import { useMemo } from "react";
import { useVirtualRows, virtualRowThreshold } from "../virtual-rows";
import type { createDiffHighlighter } from "./diff-highlight";
import { SplitRows, UnifiedLines, type LineSelection } from "./diff-lines";
import { splitDiffLines } from "./split-diff";

const pageSize = 500;

export function DiffViewport({
  file,
  split,
  highlight,
  onSelectLine,
}: {
  file: UnifiedDiffFile;
  split: boolean;
  highlight?: ReturnType<typeof createDiffHighlighter>;
  onSelectLine?: (line: LineSelection, extend: boolean) => void;
}) {
  const { t } = useLocale();
  const splitRows = useMemo(() => (split ? splitDiffLines(file.lines) : undefined), [file, split]);
  const count = splitRows?.length ?? file.lines.length;
  const keys = useMemo(() => Array.from({ length: count }, (_, index) => index), [count]);
  const rows = useVirtualRows({ keys, estimate: 24 });
  const contentWidth = useMemo(() => {
    if (split || file.lines.length <= virtualRowThreshold) return undefined;
    // Keep the horizontal scrollbar stable as long lines enter and leave the window.
    return file.lines.reduce((width, line) => {
      const characters = line.text.length + (line.text.match(/\t/g)?.length ?? 0) * 7;
      return Math.max(width, characters);
    }, 0);
  }, [file, split]);
  const props = { highlight, oldPath: file.oldPath, newPath: file.newPath, onSelectLine };
  const pageStart = Math.floor((rows.atEnd ? count - 1 : rows.first) / pageSize) * pageSize;
  return (
    <>
      <ScrollArea
        label={t(m.reviewDiff)}
        className="max-h-[28rem] [overflow-anchor:none]"
        viewportRef={rows.viewport}
      >
        {splitRows ? (
          <SplitRows rows={splitRows} window={rows} {...props} />
        ) : (
          <UnifiedLines lines={file.lines} window={rows} contentWidth={contentWidth} {...props} />
        )}
      </ScrollArea>
      {count > pageSize && (
        <nav
          aria-label={t(m.reviewDiff)}
          className="flex flex-wrap items-center justify-end gap-2 border-t border-border p-2"
        >
          <span role="status" className="font-mono text-xs text-muted-foreground">
            {pageStart + 1}–{Math.min(pageStart + pageSize, count)} / {count}
          </span>
          <Button
            size="sm"
            disabled={pageStart === 0}
            onClick={() => rows.scrollTo(pageStart - pageSize)}
          >
            {t(m.reviewPreviousLines)}
          </Button>
          <Button
            size="sm"
            disabled={pageStart + pageSize >= count}
            onClick={() => rows.scrollTo(pageStart + pageSize)}
          >
            {t(m.reviewNextLines)}
          </Button>
        </nav>
      )}
    </>
  );
}
