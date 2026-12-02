"use dom";

import type { UnifiedDiffFile } from "@kipivo/protocol";
import type { DOMProps } from "expo/dom";
import { useEffect, useRef, useState } from "react";
import { adjacentHunk, sourceRow } from "./diff-position";

const rowHeight = 22;
const overscan = 12;

export default function DiffReader({
  file,
  labels,
  colors,
}: {
  file: UnifiedDiffFile;
  colors: {
    dark: boolean;
    canvas: string;
    ink: string;
    line: string;
    accent: string;
    positive: string;
    danger: string;
  };
  labels: {
    previous: string;
    next: string;
    old: string;
    after: string;
    line: string;
    go: string;
    omitted: string;
  };
  dom?: DOMProps;
}) {
  const viewport = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(600);
  const [top, setTop] = useState(0);
  const [side, setSide] = useState<"oldLine" | "newLine">("newLine");
  const [input, setInput] = useState("");
  const [missing, setMissing] = useState(false);
  const [target, setTarget] = useState<number>();
  useEffect(() => {
    const element = viewport.current;
    if (!element) return;
    const observer = new ResizeObserver(() => setHeight(element.clientHeight));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const first = Math.max(0, top - overscan);
  const end = top + Math.ceil(height / rowHeight) + overscan;
  function jump(row: number | undefined) {
    if (row === undefined) return;
    setMissing(row < 0);
    if (row < 0) return;
    setTarget(row);
    viewport.current?.scrollTo({ top: row * rowHeight });
  }
  const previous = adjacentHunk(file, top, "previous");
  const next = adjacentHunk(file, top, "next");
  return (
    <main
      style={{
        position: "fixed",
        inset: 0,
        display: "flex",
        flexDirection: "column",
        background: colors.canvas,
        color: colors.ink,
        colorScheme: colors.dark ? "dark" : "light",
        fontFamily: "system-ui",
      }}
    >
      <style>{`
        button, input { font: inherit; min-height: 44px; box-sizing: border-box; }
        button { padding-inline: 10px; }
        form, nav { display: flex; align-items: center; gap: 4px; padding: 4px; }
        form { flex-wrap: wrap; }
        input { width: 6em; }
      `}</style>
      <nav>
        <button disabled={previous === undefined} onClick={() => jump(previous)}>
          {labels.previous}
        </button>
        <button disabled={next === undefined} onClick={() => jump(next)}>
          {labels.next}
        </button>
      </nav>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          jump(sourceRow(file, side, input));
        }}
      >
        <button type="button" aria-pressed={side === "oldLine"} onClick={() => setSide("oldLine")}>
          {side === "oldLine" && "✓ "}
          {labels.old}
        </button>
        <button type="button" aria-pressed={side === "newLine"} onClick={() => setSide("newLine")}>
          {side === "newLine" && "✓ "}
          {labels.after}
        </button>
        <input
          aria-label={labels.line}
          placeholder={labels.line}
          inputMode="numeric"
          value={input}
          onChange={(event) => setInput(event.target.value)}
        />
        <button type="submit">{labels.go}</button>
      </form>
      {missing && <div role="status">{labels.omitted}</div>}
      <div
        ref={viewport}
        style={{ overflow: "auto", flex: 1, minHeight: 0 }}
        onScroll={(event) => setTop(Math.floor(event.currentTarget.scrollTop / rowHeight))}
      >
        <div style={{ height: Math.max(0, file.lines.length - 1) * rowHeight + height }}>
          <div
            style={{
              width: "max-content",
              minWidth: "100%",
              transform: `translateY(${first * rowHeight}px)`,
            }}
          >
            {file.lines.slice(first, end).map((line, offset) => {
              const row = first + offset;
              const color =
                line.kind === "addition"
                  ? colors.positive
                  : line.kind === "deletion"
                    ? colors.danger
                    : line.kind === "hunk"
                      ? colors.accent
                      : colors.ink;
              return (
                <div
                  key={row}
                  style={{
                    height: rowHeight,
                    lineHeight: `${rowHeight}px`,
                    whiteSpace: "pre",
                    fontFamily: "monospace",
                    color,
                    background: row === target ? colors.line : undefined,
                  }}
                >
                  {String(line.oldLine ?? "").padStart(5)} {String(line.newLine ?? "").padStart(5)}{" "}
                  {line.text}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </main>
  );
}
