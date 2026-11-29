import { parseUnifiedDiff, type UnifiedDiffFile, type UnifiedDiffLine } from "@kipivo/protocol";
import { Button, ScrollArea } from "@kipivo/ui";
import { useEffect, useMemo, useState } from "react";
import { DiffFileTree } from "./diff-file-tree";
import { useMessages } from "../shared";

const pageSize = 500;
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

export function UnifiedDiff({ content }: { content: string }) {
  const { t } = useMessages();
  const files = useMemo(() => parseUnifiedDiff(content), [content]);
  const [selected, setSelected] = useState(0);
  const index = files[selected] ? selected : 0;
  const file = files[index];
  if (!file) return <p className="p-4 text-sm text-muted-foreground">{t("review.noChanges")}</p>;
  return (
    <div className="grid min-w-0 divide-y divide-line lg:grid-cols-[minmax(11rem,15rem)_minmax(0,1fr)] lg:divide-x lg:divide-y-0">
      <DiffFileTree files={files} selected={index} onSelect={setSelected} />
      <DiffFile key={index} file={file} />
    </div>
  );
}

function DiffFile({ file }: { file: UnifiedDiffFile }) {
  const { t } = useMessages();
  const [page, setPage] = useState(0);
  const fileName = file.newPath ?? file.oldPath ?? t("review.diff");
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
  return (
    <section aria-label={fileName} className="min-w-0">
      <h4
        className="border-b border-line px-3 py-2 font-mono text-xs font-semibold wrap-anywhere"
        aria-live="polite"
      >
        {file.oldPath && file.newPath && file.oldPath !== file.newPath
          ? `${file.oldPath} → ${file.newPath}`
          : fileName}
      </h4>
      <ScrollArea key={current} label={t("review.diff")} className="max-h-[28rem]">
        <pre className="w-max min-w-full py-2 font-mono text-xs leading-6">
          <code>
            {visible.map((line, i) => {
              const source =
                line.kind === "context" || line.kind === "addition" || line.kind === "deletion";
              const tokens = source ? highlight?.(line.text.slice(1)) : undefined;
              return (
                <span key={offset + i} className={`flex min-w-full ${rowTone[line.kind]}`}>
                  <span
                    aria-hidden="true"
                    className="w-10 shrink-0 px-2 text-right text-muted-foreground select-none"
                  >
                    {line.oldLine}
                  </span>
                  <span
                    aria-hidden="true"
                    className="w-10 shrink-0 border-r border-line px-2 text-right text-muted-foreground select-none"
                  >
                    {line.newLine}
                  </span>
                  <span className="px-2 whitespace-pre">
                    {tokens ? (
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
                          <span
                            key={index}
                            className={token.kind ? tokenTone[token.kind] : undefined}
                          >
                            {token.text}
                          </span>
                        ))}
                      </>
                    ) : (
                      line.text
                    )}
                    {"\n"}
                  </span>
                </span>
              );
            })}
          </code>
        </pre>
      </ScrollArea>
      {maxPage > 0 && (
        <nav
          aria-label={t("review.diff")}
          className="flex flex-wrap items-center justify-end gap-2 border-t border-line p-2"
        >
          <span role="status" className="font-mono text-xs text-muted-foreground">
            {offset + 1}–{offset + visible.length} / {file.lines.length}
          </span>
          <Button size="sm" disabled={current === 0} onClick={() => setPage(current - 1)}>
            {t("review.previousLines")}
          </Button>
          <Button size="sm" disabled={current >= maxPage} onClick={() => setPage(current + 1)}>
            {t("review.nextLines")}
          </Button>
        </nav>
      )}
    </section>
  );
}
