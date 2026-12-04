import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import type { UnifiedDiffLine } from "@kipivo/protocol";
import type { createDiffHighlighter } from "./diff-highlight";
import { splitDiffLines } from "./split-diff";
import type { VirtualRowWindow } from "../virtual-rows";

type Highlight = ReturnType<typeof createDiffHighlighter>;
export type LineSelection = { side: "old" | "new"; line: number; filePath: string };
type SelectLine = (line: LineSelection, extend: boolean) => void;
type LinesProps = {
  lines: readonly UnifiedDiffLine[];
  highlight?: Highlight;
  oldPath?: string | null;
  newPath?: string | null;
  onSelectLine?: SelectLine;
};

const rowTone: Record<UnifiedDiffLine["kind"], string> = {
  meta: "bg-muted text-muted-foreground",
  hunk: "bg-accent text-accent-foreground",
  addition: "bg-success-soft text-foreground",
  deletion: "bg-destructive/10 text-foreground",
  context: "text-foreground",
};
const tokenTone = {
  comment: "text-muted-foreground",
  string: "text-success",
  number: "text-accent-foreground",
  keyword: "font-semibold text-accent-foreground",
};

function LineSource({ line, highlight }: { line: UnifiedDiffLine; highlight?: Highlight }) {
  const source = line.kind === "context" || line.kind === "addition" || line.kind === "deletion";
  const tokens = source ? highlight?.(line.text.slice(1)) : undefined;
  if (!tokens) return line.text;
  return (
    <>
      <span
        className={
          line.kind === "addition"
            ? "font-semibold text-success"
            : line.kind === "deletion"
              ? "font-semibold text-destructive"
              : undefined
        }
      >
        {line.text[0]}
      </span>
      {tokens.map((token, index) => (
        <span key={index} className={token.kind ? tokenTone[token.kind] : undefined}>
          {token.text}
        </span>
      ))}
    </>
  );
}

function LineNumber({
  value,
  side,
  path,
  onSelectLine,
}: {
  value?: number;
  side: "old" | "new";
  path?: string | null;
  onSelectLine?: SelectLine;
}) {
  const { t } = useLocale();
  const className =
    "w-10 shrink-0 border-e border-border px-2 text-right text-muted-foreground select-none";
  if (value !== undefined && path && onSelectLine) {
    return (
      <button
        type="button"
        data-review-comment
        className={`${className} cursor-pointer hover:bg-accent focus-visible:outline focus-visible:outline-primary`}
        aria-label={`${t(m.reviewAddComment)} · ${t(side === "old" ? m.reviewOld : m.reviewNew)} ${value}`}
        onClick={(event) => onSelectLine({ side, line: value, filePath: path }, event.shiftKey)}
      >
        {value}
      </button>
    );
  }
  return (
    <span aria-hidden="true" className={className}>
      {value}
    </span>
  );
}

export function UnifiedLines({
  lines,
  highlight,
  oldPath,
  newPath,
  onSelectLine,
  window,
  contentWidth,
}: LinesProps & { window?: VirtualRowWindow; contentWidth?: number }) {
  const visible = window ? lines.slice(window.start, window.end) : lines;
  return (
    <pre
      className="w-max min-w-full py-2 font-mono text-xs leading-6"
      style={contentWidth ? { minWidth: `max(100%, calc(${contentWidth}ch + 6rem))` } : undefined}
    >
      <code>
        {!!window?.before && (
          <span aria-hidden="true" className="block" style={{ height: window.before }} />
        )}
        {visible.map((line, index) => (
          <span
            key={(window?.start ?? 0) + index}
            data-index={window?.measureRow ? window.start + index : undefined}
            ref={window?.measureRow}
            className={`flex min-w-full ${rowTone[line.kind]}`}
          >
            <LineNumber
              value={line.oldLine}
              path={oldPath}
              side="old"
              onSelectLine={onSelectLine}
            />
            <LineNumber
              value={line.newLine}
              path={newPath}
              side="new"
              onSelectLine={onSelectLine}
            />
            <span className="px-2 whitespace-pre">
              <LineSource line={line} highlight={highlight} />
              {"\n"}
            </span>
          </span>
        ))}
        {!!window?.after && (
          <span aria-hidden="true" className="block" style={{ height: window.after }} />
        )}
      </code>
    </pre>
  );
}

export function SplitLines({ lines, ...props }: LinesProps) {
  return <SplitRows rows={splitDiffLines(lines)} {...props} />;
}

export function SplitRows({
  rows,
  highlight,
  oldPath,
  newPath,
  onSelectLine,
  window,
}: Omit<LinesProps, "lines"> & {
  rows: ReturnType<typeof splitDiffLines>;
  window?: VirtualRowWindow;
}) {
  const { t } = useLocale();
  const visible = window ? rows.slice(window.start, window.end) : rows;
  return (
    <table className="w-full table-fixed border-collapse text-left font-mono text-xs leading-6">
      <thead className="sticky top-0 z-10 bg-card">
        <tr>
          <th scope="col" className="border-b border-e border-border px-2">
            {t(m.reviewOld)}
          </th>
          <th scope="col" className="border-b border-border px-2">
            {t(m.reviewNew)}
          </th>
        </tr>
      </thead>
      <tbody>
        {!!window?.before && <SplitSpacer height={window.before} />}
        {visible.map((row, index) => (
          <tr
            key={(window?.start ?? 0) + index}
            data-index={window?.measureRow ? window.start + index : undefined}
            ref={window?.measureRow}
          >
            {"header" in row ? (
              <td
                colSpan={2}
                className={`px-2 wrap-anywhere whitespace-pre-wrap ${rowTone[row.header.kind]}`}
              >
                {row.header.text}
              </td>
            ) : (
              <>
                <SplitCell
                  line={row.before}
                  highlight={highlight}
                  path={oldPath}
                  onSelectLine={onSelectLine}
                  before
                />
                <SplitCell
                  line={row.after}
                  highlight={highlight}
                  path={newPath}
                  onSelectLine={onSelectLine}
                />
              </>
            )}
          </tr>
        ))}
        {!!window?.after && <SplitSpacer height={window.after} />}
      </tbody>
    </table>
  );
}

function SplitSpacer({ height }: { height: number }) {
  return (
    <tr aria-hidden="true">
      <td colSpan={2} style={{ height }} className="p-0" />
    </tr>
  );
}

function SplitCell({
  line,
  highlight,
  before,
  path,
  onSelectLine,
}: {
  line?: UnifiedDiffLine;
  highlight?: Highlight;
  before?: boolean;
  path?: string | null;
  onSelectLine?: SelectLine;
}) {
  return (
    <td
      className={`align-top ${before ? "border-e border-border" : ""} ${line ? rowTone[line.kind] : "bg-muted"}`}
    >
      {line && (
        <div className="flex">
          <LineNumber
            value={before ? line.oldLine : line.newLine}
            path={path}
            side={before ? "old" : "new"}
            onSelectLine={onSelectLine}
          />
          <code className="min-w-0 px-2 wrap-anywhere whitespace-pre-wrap">
            <LineSource line={line} highlight={highlight} />
          </code>
        </div>
      )}
    </td>
  );
}
