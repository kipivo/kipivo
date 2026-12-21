import { useTranslations } from "@kipivo/i18n/desktop";
import {
  AtSign,
  Bot,
  Check,
  File,
  FileDiff,
  FileText,
  Image,
  Paperclip,
  Quote,
  X,
} from "lucide-react";
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { matchesModel, providerName, selectModel, workspace } from "../../lib/agent.ts";
import { Dialog } from "./dialog.tsx";
import type { ChatController } from "./use-chat.ts";

type Choice = { file: boolean; title: string; detail: string; choose: () => void };

export function useMentions(chat: ChatController) {
  const t = useTranslations("app");
  const { draft, write, editor, input } = chat.composer;
  const id = useId();
  const [closed, setClosed] = useState<string | null>(null);
  const [index, setIndex] = useState(0);
  const [files, setFiles] = useState<{
    key: string;
    paths: string[];
    failed?: boolean;
    limited?: boolean;
  } | null>(null);
  const token = /(?:^|\s)@([^\s@]*)$/u.exec(draft)?.[1];
  const enabled = token !== undefined && closed !== draft && !chat.detached;
  const key = enabled && chat.folder ? chat.work.project?.key : undefined;
  const query = token?.toLowerCase() ?? "";
  useEffect(() => {
    if (!key) return;
    let ignore = false;
    void workspace
      .inspect(key, { type: "files" })
      .then((r) => {
        if (!ignore && r.type === "files") setFiles({ key, paths: r.paths, limited: r.truncated });
      })
      .catch(() => {
        if (!ignore) setFiles({ key, paths: [], failed: true });
      });
    return () => {
      ignore = true;
    };
  }, [key]);
  useEffect(() => {
    setIndex(0);
    if (closed !== draft) setClosed(null);
  }, [draft, closed]);
  const choices: Choice[] = [];
  function complete() {
    write(draft.slice(0, draft.lastIndexOf("@")));
    setIndex(0);
  }
  if (enabled) {
    if (key && files?.key === key) {
      for (const path of files.paths) {
        if (!path.toLowerCase().includes(query)) continue;
        choices.push({
          file: true,
          title: path,
          detail: t("attachments.fileRefs"),
          choose: () => {
            complete();
            editor.add({ kind: "path", name: path, text: path });
          },
        });
        if (choices.length >= 8) break;
      }
    }
    if (!chat.busy && !chat.blocked) {
      for (const item of chat.catalog.models
        .filter((model) =>
          matchesModel(model, query, [model.name || model.kind, providerName(model)]),
        )
        .slice(0, 6)) {
        choices.push({
          file: false,
          title: item.name || item.kind,
          detail: providerName(item) || item.kind,
          choose: () => {
            complete();
            chat.changeModel(selectModel(item));
          },
        });
      }
    }
  }
  const selected = Math.min(choices.length - 1, index);
  const active = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    active.current?.scrollIntoView({ block: "nearest" });
  }, [selected, enabled]);
  function keydown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (!enabled) return false;
    if (e.key === "Escape") setClosed(draft);
    else if (!choices.length && e.key === "Enter" && !e.shiftKey && key && files?.key !== key) {
      e.preventDefault();
      return true;
    } else if (!choices.length) return false;
    else if (e.key === "ArrowUp" || e.key === "ArrowDown")
      setIndex((selected + choices.length + (e.key === "ArrowDown" ? 1 : -1)) % choices.length);
    else if ((e.key === "Enter" && !e.shiftKey) || (e.key === "Tab" && !e.shiftKey))
      choices[selected]?.choose();
    else return false;
    e.preventDefault();
    return true;
  }
  const menu = enabled ? (
    <div className="studio-mentions" role="listbox" id={id} aria-label={t("attachments.mention")}>
      {choices.map((c, i) => (
        <button
          key={i}
          ref={selected === i ? active : null}
          role="option"
          tabIndex={-1}
          type="button"
          id={id + "-" + i}
          className="studio-row w-full aria-selected:bg-hover"
          aria-selected={selected === i}
          onMouseDown={(e) => e.preventDefault()}
          onClick={c.choose}
          title={c.file ? t("attachments.refHelp") : t("attachments.switch", { model: c.title })}
        >
          {c.file ? <File /> : <Bot />}
          <bdi className="truncate">{c.title}</bdi>
          <span className="ml-auto shrink-0 text-xs text-secondary">{c.detail}</span>
        </button>
      ))}
      {!choices.length && (
        <p className="studio-note px-2 py-1">
          {t(key && files?.key !== key ? "attachments.loading" : "attachments.noFiles")}
        </p>
      )}
      {files?.key === key && key && (files?.limited || files?.failed) && (
        <p className="studio-note px-2 py-1">
          {t(files.failed ? "attachments.failed" : "attachments.limited")}
        </p>
      )}
    </div>
  ) : null;
  return {
    menu,
    keydown,
    controls: enabled ? id : undefined,
    selected: selected >= 0 ? id + "-" + selected : undefined,
    show: () => {
      setClosed(null);
      write(draft + (!draft || /\s$/.test(draft) ? "@" : " @"));
      input.current?.focus();
    },
    hide: () => setClosed(draft),
  };
}

export function ContextButton({ chat, mention }: { chat: ChatController; mention: () => void }) {
  const t = useTranslations("app");
  const [open, setOpen] = useState(false);
  const { editor } = chat.composer;
  const upload = useRef<HTMLInputElement>(null);
  const canReview = !!chat.folder && chat.kind !== "acp" && chat.access === "readOnly";
  return (
    <>
      <input
        className="hidden"
        ref={upload}
        type="file"
        multiple
        onChange={(e) => {
          void editor.attach(Array.from(e.target.files ?? []));
          e.target.value = "";
        }}
      />
      <button
        type="button"
        className="tool shrink-0 px-1.5"
        aria-label={t("attachments.add")}
        title={t("attachments.hint")}
        disabled={chat.detached || editor.reading}
        onClick={() => setOpen(true)}
      >
        <Paperclip />
      </button>
      {open && (
        <Dialog title={t("attachments.add")} close={() => setOpen(false)}>
          <div className="space-y-1 p-3">
            <button
              type="button"
              className="studio-row w-full"
              onClick={() => {
                setOpen(false);
                upload.current?.click();
              }}
            >
              <FileText />
              {t("attachments.files")}
            </button>
            <button
              type="button"
              className="studio-row w-full"
              onClick={() => {
                setOpen(false);
                requestAnimationFrame(mention);
              }}
            >
              <AtSign />
              {t("attachments.mention")}
            </button>
            <button
              type="button"
              className="studio-row w-full"
              disabled={!canReview}
              aria-pressed={editor.draft.review}
              onClick={() => {
                editor.toggleReview();
                setOpen(false);
              }}
            >
              <FileDiff />
              {t("changes.propose")}
              {editor.draft.review && <Check className="ml-auto" />}
            </button>
            <p className="studio-note px-2 py-1">
              {t(canReview ? "changes.proposeNote" : "tasks.reviewOnly")}
            </p>
            <p className="studio-note border-t border-line px-2 pt-3">{t("attachments.hint")}</p>
          </div>
        </Dialog>
      )}
    </>
  );
}

export function ContextChips({ chat }: { chat: ChatController }) {
  const t = useTranslations("app");
  const { editor } = chat.composer;
  const { parts, review } = editor.draft;
  if (!review && !parts.length && !editor.reading && !editor.error) return null;
  return (
    <div className="mb-2 flex max-h-24 flex-wrap gap-1.5 overflow-auto">
      {review && (
        <button type="button" className="studio-chip text-accent" onClick={editor.toggleReview}>
          <FileDiff />
          {t("changes.propose")}
          <X />
        </button>
      )}
      {parts.map((p, index) => (
        <button
          type="button"
          className="studio-chip"
          key={index}
          aria-label={t("attachments.remove", { name: p.name })}
          title={p.kind === "quote" ? p.text : p.name}
          onClick={() => editor.remove(index)}
        >
          {p.kind === "image" ? <Image /> : p.kind === "quote" ? <Quote /> : <File />}
          <span className="truncate">
            {p.kind === "quote" ? p.name + " · " + p.text.slice(0, 60) : p.name}
          </span>
          <X />
        </button>
      ))}
      {editor.reading && <p className="studio-note">{t("attachments.reading")}</p>}
      {editor.error && (
        <div role="alert" className="studio-note flex w-full items-center gap-2 text-accent">
          {t(editor.error)}
          {!editor.issue && (
            <button
              type="button"
              className="tool"
              aria-label={t("studio.close")}
              onClick={editor.clearError}
            >
              <X />
            </button>
          )}
        </div>
      )}
    </div>
  );
}
