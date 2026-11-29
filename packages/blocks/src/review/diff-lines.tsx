import type { UnifiedDiffLine } from "@kipivo/protocol";
import type { createDiffHighlighter } from "./diff-highlight";
import { splitDiffLines } from "./split-diff";
import { useMessages } from "../shared";

type Highlight = ReturnType<typeof createDiffHighlighter>;
type LinesProps = { lines: readonly UnifiedDiffLine[]; highlight?: Highlight };

const rowTone: Record<UnifiedDiffLine["kind"], string> = {
  meta: "bg-raised text-muted-foreground",
  hunk: "bg-accent-soft text-accent-foreground",
  addition: "bg-positive-soft text-ink",
  deletion: "bg-danger-soft text-ink",
  context: "text-ink",
};
const tokenTone = {
  comment: "text-muted-foreground",
  string: "text-positive",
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
            ? "font-semibold text-positive"
            : line.kind === "deletion"
              ? "font-semibold text-danger"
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

function LineNumber({ value }: { value?: number }) {
  return (
    <span
      aria-hidden="true"
      className="w-10 shrink-0 border-e border-line px-2 text-right text-muted-foreground select-none"
    >
      {value}
    </span>
  );
}

export function UnifiedLines({ lines, highlight }: LinesProps) {
  return (
    <pre className="w-max min-w-full py-2 font-mono text-xs leading-6">
      <code>
        {lines.map((line, index) => (
          <span key={index} className={`flex min-w-full ${rowTone[line.kind]}`}>
            <LineNumber value={line.oldLine} />
            <LineNumber value={line.newLine} />
            <span className="px-2 whitespace-pre">
              <LineSource line={line} highlight={highlight} />
              {"\n"}
            </span>
          </span>
        ))}
      </code>
    </pre>
  );
}

export function SplitLines({ lines, highlight }: LinesProps) {
  const { t } = useMessages();
  return (
    <table className="w-full table-fixed border-collapse text-left font-mono text-xs leading-6">
      <thead className="sticky top-0 z-10 bg-panel">
        <tr>
          <th scope="col" className="border-b border-e border-line px-2">
            {t("review.old")}
          </th>
          <th scope="col" className="border-b border-line px-2">
            {t("review.new")}
          </th>
        </tr>
      </thead>
      <tbody>
        {splitDiffLines(lines).map((row, index) => (
          <tr key={index}>
            {"header" in row ? (
              <td
                colSpan={2}
                className={`px-2 wrap-anywhere whitespace-pre-wrap ${rowTone[row.header.kind]}`}
              >
                {row.header.text}
              </td>
            ) : (
              <>
                <SplitCell line={row.before} highlight={highlight} before />
                <SplitCell line={row.after} highlight={highlight} />
              </>
            )}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function SplitCell({
  line,
  highlight,
  before,
}: {
  line?: UnifiedDiffLine;
  highlight?: Highlight;
  before?: boolean;
}) {
  return (
    <td
      className={`align-top ${before ? "border-e border-line" : ""} ${line ? rowTone[line.kind] : "bg-raised"}`}
    >
      {line && (
        <div className="flex">
          <LineNumber value={before ? line.oldLine : line.newLine} />
          <code className="min-w-0 px-2 wrap-anywhere whitespace-pre-wrap">
            <LineSource line={line} highlight={highlight} />
          </code>
        </div>
      )}
    </td>
  );
}
