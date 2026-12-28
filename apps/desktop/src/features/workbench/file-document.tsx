import { ArrowLeft, Check, MessageSquarePlus, RefreshCw, Undo2, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { Workspace } from "../../app/controller.js";
import type { FileLocation } from "../../app/project-panel.js";
import {
  Desktop,
  type Comparison,
  type FileReference,
  type ProjectFile,
} from "../../bindings.gen.js";
import { Dialog } from "../../components/dialog.js";
import { errorKey, type Labels } from "../../i18n/index.js";
import { Compare } from "./changes.js";
import {
  csvRecords,
  csvSelection,
  documentKind,
  preserveSource,
  replaceCell,
  searchLiteral,
  taskMarker,
  textLines,
  toggleCheckbox,
} from "./file-format.js";
import { FileTable } from "./file-table.js";

type Range = { start: number; end: number };
type Mode = "source" | "preview" | "edit";

function Source({
  text,
  range,
  setRange,
  t,
  query,
}: {
  text: string;
  range?: Range;
  setRange: (r?: Range) => void;
  t: Labels;
  query?: string;
}) {
  const node = useRef<HTMLDivElement>(null);
  const anchor = useRef(range?.start);
  const lines = useMemo(() => textLines(text), [text]);
  const pattern = useMemo(() => (query ? searchLiteral(query) : undefined), [query]);
  useEffect(() => {
    if (range)
      node.current
        ?.querySelector('[data-source-line="' + range.start + '"]')
        ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [range?.start]);
  function picked() {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || !selection.rangeCount) return;
    const selectionRange = selection.getRangeAt(0);
    const number = (n: Node) =>
      Number(
        (n instanceof Element ? n : n.parentElement)?.closest<HTMLElement>("[data-source-line]")
          ?.dataset.sourceLine,
      );
    if (!node.current?.contains(selectionRange.commonAncestorContainer)) return;
    const start = number(selectionRange.startContainer),
      end = number(selectionRange.endContainer);
    if (start && end) setRange({ start, end });
  }
  return (
    <div className="file-lines" ref={node} onMouseUp={picked} onKeyUp={picked}>
      {lines.map((text, i) => {
        const line = i + 1;
        const selected = !!range && line >= range.start && line <= range.end;
        const match = selected && pattern?.exec(text);
        return (
          <div key={i} data-source-line={line} data-selected={selected}>
            <button
              aria-pressed={selected}
              aria-label={t.files.line(line)}
              onClick={(e) => {
                if (e.shiftKey && anchor.current) {
                  setRange({
                    start: Math.min(line, anchor.current),
                    end: Math.max(line, anchor.current),
                  });
                  return;
                }
                anchor.current = line;
                setRange(
                  selected && range.start === range.end ? undefined : { start: line, end: line },
                );
              }}
            >
              {line}
            </button>
            <code>
              {!match ? (
                text
              ) : (
                <>
                  {text.slice(0, match.index)}
                  <mark>{match[0]}</mark>
                  {text.slice(match.index + match[0].length)}
                </>
              )}
            </code>
          </div>
        );
      })}
    </div>
  );
}

function MarkdownDocument({
  text,
  edit,
  t,
}: {
  text: string;
  edit: (s: string) => void;
  t: Labels;
}) {
  const lines = useMemo(() => text.split("\n"), [text]);
  return (
    <div className="markdown file-markdown">
      <Markdown
        skipHtml
        remarkPlugins={[remarkGfm]}
        components={{
          a: ({ children }) => <span>{children}</span>,
          img: ({ alt }) => <span>{alt}</span>,
          input: () => null,
          li: ({ node, className, children }) => {
            const pos = node?.position?.start;
            const task = className?.includes("task-list-item") && pos;
            const mark = task ? taskMarker(lines[task.line - 1] ?? "", task.column) : undefined;
            const first = node?.children.find((child) => child.type === "element");
            const box =
              first?.tagName === "p"
                ? first.children.find((child) => child.type === "element")
                : first;
            const checked = box?.tagName === "input" && box.properties.checked === true;
            return (
              <li className={className}>
                {task && (
                  <input
                    type="checkbox"
                    aria-label={t.files.line(task.line)}
                    checked={mark?.checked ?? checked}
                    disabled={!mark}
                    onChange={() => edit(toggleCheckbox(text, task.line, task.column))}
                  />
                )}
                {children}
              </li>
            );
          },
        }}
      >
        {text.replace(/^\uFEFF/, "")}
      </Markdown>
    </div>
  );
}

export function FileDocument({ app, target }: { app: Workspace; target: FileLocation }) {
  const { state: s, t, projectPanel: panel } = app;
  const buffer = panel.buffer(target.path);
  const [loaded, setLoaded] = useState<ProjectFile>();
  const [problem, setProblem] = useState<ReturnType<typeof errorKey>>();
  const [refresh, reload] = useState(0);
  const [initial, setInitial] = useState(true);
  const kind = documentKind(target.path);
  const rich = kind === "csv" || kind === "markdown";
  const mode = target.mode ?? (rich && target.selection?.kind !== "lines" ? "preview" : "source");
  const setMode = (mode: Mode) => panel.position({ mode });
  const filter = target.filter ?? "";
  const setFilter = (filter: string) => panel.position({ filter });
  const [preview, setPreview] = useState<Comparison>();
  const [checking, setChecking] = useState(false);
  const [discard, setDiscard] = useState(false);
  const base = buffer?.file ?? loaded;
  const text = buffer?.text ?? loaded?.text ?? "";
  const rows = useMemo(() => (kind === "csv" ? csvRecords(text) : undefined), [kind, text]);
  const dirty = !!buffer;
  const conflict = !!buffer && !!loaded && buffer.file.version !== loaded.version;
  const moved = !!target.selection && target.selection.version !== base?.version;
  const selection = moved ? undefined : target.selection;
  const range = selection?.kind === "lines" ? selection : undefined;
  const selected = selection?.kind === "records" ? selection.indices : [];
  const records = base && rows ? csvSelection(base, rows, selected, app.references) : undefined;
  const slots = s.promptLimits.references;
  const recordCount = records?.count ?? 0;
  const clearSelection = () => {
    setProblem(undefined);
    panel.position({ mode, selection: undefined });
  };
  const setRange = (range?: Range) => {
    setProblem(undefined);
    panel.position({
      mode: "source",
      selection:
        range && base
          ? { kind: "lines", version: base.version, start: range.start, end: range.end }
          : undefined,
    });
  };
  const select = (indices: number[]) => {
    if (!base || !rows) return;
    if (
      indices.length > selected.length &&
      csvSelection(base, rows, indices, app.references).count > slots
    )
      return;
    setProblem(undefined);
    panel.position({
      selection: indices.length ? { kind: "records", indices, version: base.version } : undefined,
    });
  };
  useEffect(() => {
    let active = true;
    setProblem(undefined);
    void Desktop.projectFile(s.revision, target.path).then(
      (file) => {
        if (!active) return;
        setLoaded(file);
        setInitial(false);
      },
      (reason) => {
        if (active) {
          setProblem(errorKey(reason));
          setLoaded(undefined);
          setInitial(false);
        }
      },
    );
    return () => {
      active = false;
    };
  }, [s.revision, target.path, refresh]);
  function edit(next: string) {
    if (!base) return;
    panel.edit(base, next);
    setPreview(undefined);
    setProblem(undefined);
    if (target.selection) clearSelection();
  }
  async function ask() {
    if (!base || dirty || moved) return;
    const ref: FileReference = { path: base.path, version: base.version, start: 0, end: 0 };
    let refs = [ref];
    if (selected.length) {
      if (!records) return setProblem("REFERENCE_CHANGED");
      refs = records.selected;
      if (refs.length !== selected.length) return setProblem("REFERENCE_CHANGED");
    } else if (range) {
      refs = [{ ...ref, start: range.start, end: range.end, header: range.header }];
    }
    const error = await app.attach(refs);
    if (error === "REFERENCE_LIMIT" && !range && !selected.length) setMode("source");
    setProblem(error);
  }
  async function review() {
    if (!base || !dirty || checking) return;
    setProblem(undefined);
    setChecking(true);
    try {
      setPreview(
        await Desktop.previewFile(s.revision, { path: base.path, version: base.version, text }),
      );
    } catch (reason) {
      setProblem(errorKey(reason));
    } finally {
      setChecking(false);
    }
  }
  function save() {
    if (!base || !preview) return;
    const req = {
      path: base.path,
      version: base.version,
      text: preview.after,
      locale: app.locale,
      stamp: preview.stamp,
    };
    void app.action(
      (current) => Desktop.saveFile(current.revision, req),
      () => {
        panel.edit(base, base.text);
        setPreview(undefined);
        setLoaded(undefined);
        setInitial(true);
        setProblem(undefined);
        panel.position({
          mode: rich ? "preview" : "source",
          selection: undefined,
        });
        reload((n) => n + 1);
      },
      (key) => {
        setProblem(key);
        setPreview(undefined);
      },
    );
  }
  const canUndo =
    s.lastWrite?.manual && !s.lastWrite.undone && s.lastWrite.files[0]?.path === target.path;
  const heading = target.path.split("/").at(-1)!;
  return (
    <div className="file-document">
      <div className="file-tools">
        <button
          className="icon small"
          title={t.files.back}
          aria-label={t.files.back}
          onClick={panel.back}
        >
          <ArrowLeft />
        </button>
        <strong title={target.path}>
          {heading}
          {dirty && " •"}
        </strong>
        <button
          className="icon small"
          title={t.refresh}
          aria-label={t.refresh}
          onClick={() => reload((n) => n + 1)}
        >
          <RefreshCw />
        </button>
      </div>
      {problem && (
        <div className="file-warning" role="alert">
          {problem === "REFERENCE_LIMIT" ? app.referenceLimit : t.errors[problem]}
        </div>
      )}
      {initial && !base && <div className="file-empty">{t.working}</div>}
      {base && (
        <>
          <div className="file-modes">
            {rich && (
              <button aria-pressed={mode === "preview"} onClick={() => setMode("preview")}>
                {kind === "csv" ? t.files.table : t.files.rendered}
              </button>
            )}
            <button aria-pressed={mode === "source"} onClick={() => setMode("source")}>
              {t.files.source}
            </button>
            {kind !== "source" && (
              <button aria-pressed={mode === "edit"} onClick={() => setMode("edit")}>
                {t.files.edit}
              </button>
            )}
          </div>
          {conflict ? (
            <div className="file-warning">{t.files.conflict}</div>
          ) : (
            moved &&
            !dirty && (
              <div className="file-warning" role="alert">
                {t.errors.REFERENCE_CHANGED}
                <button className="secondary" onClick={clearSelection}>
                  {t.files.clearSelection}
                </button>
              </div>
            )
          )}
          {mode === "edit" ? (
            <textarea
              className="file-editor"
              spellCheck={false}
              aria-label={t.files.edit}
              value={text.replace(/^\uFEFF/, "")}
              onChange={(e) => edit(preserveSource(base.text, e.target.value))}
            />
          ) : mode === "preview" && kind === "markdown" ? (
            <MarkdownDocument text={text} t={t} edit={edit} />
          ) : mode === "preview" && rows ? (
            <FileTable
              key={base.version}
              t={t}
              rows={rows}
              selected={selected}
              canSelect={!dirty && !app.busy}
              limit={recordCount >= slots ? slots : undefined}
              select={select}
              filter={filter}
              setFilter={setFilter}
              edit={(cell, value) => edit(replaceCell(text, cell, value))}
            />
          ) : (
            <>
              {mode === "preview" && <div className="file-warning">{t.files.invalidCsv}</div>}
              <Source
                key={base.version}
                text={text}
                range={range}
                setRange={setRange}
                t={t}
                query={target.query}
              />
              <small className="file-foot">
                {range
                  ? t.files.lines(range.start, range.end)
                  : selected.length
                    ? t.files.selectedRecords(selected.length)
                    : t.files.selectLines}
              </small>
            </>
          )}
          {mode === "preview" && range && (
            <small className="file-foot">{t.files.lines(range.start, range.end)}</small>
          )}
          <div className="file-bottom">
            {dirty ? (
              <>
                <button className="secondary" onClick={() => setDiscard(true)}>
                  {t.files.discard}
                </button>
                <button
                  className="primary"
                  disabled={checking || app.busy || conflict || !loaded}
                  onClick={() => void review()}
                >
                  {t.files.reviewSave}
                </button>
              </>
            ) : (
              <>
                {canUndo && (
                  <button
                    className="icon small"
                    title={t.undoWrites}
                    aria-label={t.undoWrites}
                    disabled={app.busy}
                    onClick={() =>
                      void app.action(
                        (state) => Desktop.undoWrites(state.revision, s.lastWrite!.id),
                        () => setProblem(undefined),
                        setProblem,
                      )
                    }
                  >
                    <Undo2 />
                  </button>
                )}
                {(range || selected.length > 0) && (
                  <button
                    type="button"
                    className="icon small"
                    aria-label={t.files.clearActive}
                    title={t.files.clearActive}
                    disabled={app.busy}
                    onClick={clearSelection}
                  >
                    <X />
                  </button>
                )}
                <button
                  className="secondary"
                  disabled={
                    app.busy ||
                    moved ||
                    recordCount > slots ||
                    (recordCount === slots && !selected.length && !range)
                  }
                  onClick={() => void ask()}
                >
                  <MessageSquarePlus />
                  {range || selected.length ? t.files.askSelection : t.files.askFile}
                </button>
              </>
            )}
          </div>
        </>
      )}
      {discard && (
        <Dialog
          compact
          title={t.files.discardTitle}
          closeLabel={t.close}
          close={() => setDiscard(false)}
        >
          <div className="modal-body stack">
            <p>{t.files.discardHint}</p>
            <div className="buttons">
              <button className="secondary" onClick={() => setDiscard(false)}>
                {t.cancel}
              </button>
              <button
                className="danger"
                onClick={() => {
                  if (buffer) panel.edit(buffer.file, buffer.file.text);
                  setDiscard(false);
                  setMode(rich ? "preview" : "source");
                  reload((n) => n + 1);
                }}
              >
                {t.files.discard}
              </button>
            </div>
          </div>
        </Dialog>
      )}
      {preview && (
        <Dialog
          wide
          title={t.files.reviewSave}
          closeLabel={t.close}
          close={() => setPreview(undefined)}
          locked={app.busy}
        >
          <div className="review-wrap">
            <Compare value={preview} t={t} />
            <div className="buttons">
              <button
                className="secondary"
                disabled={app.busy}
                onClick={() => setPreview(undefined)}
              >
                <X />
                {t.cancel}
              </button>
              <button
                className="primary"
                disabled={app.busy || conflict}
                data-test="save-file"
                onClick={save}
              >
                <Check />
                {t.files.save}
              </button>
            </div>
          </div>
        </Dialog>
      )}
    </div>
  );
}
