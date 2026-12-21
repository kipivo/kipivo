import { useLocale, useTranslations } from "@kipivo/i18n/desktop";
import { Check, FileDiff, PencilLine, RefreshCw, ShieldCheck } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { workspace, type Inspection } from "../../lib/agent.ts";
import { Dialog } from "./dialog.tsx";
import type { Proposal } from "./proposals.ts";

export function Diff({ text }: { text: string }) {
  const rows: { tone: string; text: string }[] = [];
  for (const line of text.split("\n")) {
    const tone = line.startsWith("+")
      ? "studio-add"
      : line.startsWith("-")
        ? "studio-del"
        : line.startsWith("@@")
          ? "bg-hover text-secondary"
          : "";
    const last = rows.at(-1);
    if (last?.tone === tone) last.text += line + "\n";
    else rows.push({ tone, text: line + "\n" });
  }
  return (
    <pre className="studio-diff" dir="ltr">
      {rows.map((row, i) => (
        <span className={"block px-4 " + row.tone} key={i}>
          {row.text}
        </span>
      ))}
    </pre>
  );
}

export function ReviewDialog({
  project,
  proposal,
  decide,
  close,
}: {
  project: string;
  proposal: Proposal;
  decide: (result: "applied" | "dismissed") => void;
  close: () => void;
}) {
  const t = useTranslations("app");
  const { locale } = useLocale();
  const [patch, setPatch] = useState(proposal.patch);
  const [preview, setPreview] = useState<Extract<Inspection, { type: "preview" }> | null>(null);
  const [editing, setEditing] = useState(false);
  const [request, setRequest] = useState(0);
  const [message, setMessage] = useState<"invalid" | "stale" | "canceled" | null>(null);
  const [waiting, setWaiting] = useState(false);
  const applying = useRef(false);
  useEffect(() => {
    if (editing) return;
    let ignore = false;
    setPreview(null);
    setMessage(null);
    void workspace
      .inspect(project, { type: "preview", patch })
      .then((result) => {
        if (ignore) return;
        if (result.type === "preview") setPreview(result);
        else setMessage("invalid");
      })
      .catch(() => {
        if (!ignore) setMessage("invalid");
      });
    return () => {
      ignore = true;
    };
  }, [patch, editing, request, project]);

  async function apply() {
    if (!preview || editing || applying.current) return;
    applying.current = true;
    setWaiting(true);
    setMessage(null);
    try {
      const approved = await workspace.approve(
        project,
        { patch, revision: preview.revision },
        locale,
      );
      if (approved) decide("applied");
      else setMessage("canceled");
    } catch {
      setPreview(null);
      setMessage("stale");
    } finally {
      applying.current = false;
      setWaiting(false);
    }
  }
  return (
    <Dialog placement="wide" title={t("changes.pending")} close={close} lock={waiting}>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-2">
        <span className="flex min-w-0 items-center gap-2 font-mono text-xs">
          <FileDiff size={16} />
          <bdi className="truncate">{preview?.path}</bdi>
        </span>
        <div className="flex items-center gap-1">
          {!editing && (
            <button
              className="tool"
              disabled={waiting}
              onClick={() => {
                setPreview(null);
                setEditing(true);
                setMessage(null);
              }}
            >
              <PencilLine />
              {t("changes.edit")}
            </button>
          )}
          <button
            className="tool"
            disabled={waiting || !patch.trim()}
            onClick={() => {
              setEditing(false);
              setPreview(null);
              setRequest((i) => i + 1);
            }}
          >
            <RefreshCw />
            {t("changes.preview")}
          </button>
        </div>
      </div>
      {editing ? (
        <textarea
          aria-label={t("changes.edit")}
          autoFocus
          className="min-h-36 w-full flex-1 resize-none p-4 font-mono text-xs/5 outline-none"
          spellCheck={false}
          maxLength={98304}
          value={patch}
          onChange={(e) => setPatch(e.target.value)}
        />
      ) : (
        <div className="studio-body">
          {preview ? (
            <Diff text={preview.text} />
          ) : (
            !message && <p className="studio-note p-4">{t("changes.loading")}</p>
          )}
        </div>
      )}
      {message && (
        <p role="alert" className="px-4 py-2 text-xs text-accent">
          {t(`changes.${message}`)}
        </p>
      )}
      <div className="border-t border-line p-4">
        <p className="studio-note mb-3 flex items-center gap-2">
          <ShieldCheck size={16} />
          {t(waiting ? "changes.waiting" : "changes.previewHelp")}
        </p>
        <div className="flex justify-end gap-2">
          <button className="tool" disabled={waiting} onClick={() => decide("dismissed")}>
            {t("changes.dismiss")}
          </button>
          <button
            className="studio-primary"
            disabled={waiting || !preview || editing}
            onClick={() => void apply()}
          >
            <Check />
            {t("changes.apply")}
          </button>
        </div>
      </div>
    </Dialog>
  );
}
