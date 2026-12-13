import type { CoreRpcClient } from "@kipivo/client";
import type { BotQuickAccess } from "@kipivo/protocol/domain";
import { useTranslations } from "@kipivo/i18n/desktop";
import { Badge, Button, Kbd } from "@kipivo/ui/web";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useId, useRef, useState } from "react";
import { quickEntries, quickShortcut } from "../../lib/bot-quick-access";

import type { BotDestination } from "../../lib/bot-types";
export function BotQuickMenu({
  rpc,
  onOpen,
  signedIn,
}: {
  rpc: CoreRpcClient;
  onOpen: (link: BotDestination) => void;
  signedIn: () => boolean;
}) {
  const t = useTranslations();
  const [open, setOpen] = useState(false);
  const active = useRef(signedIn);
  active.current = signedIn;
  useEffect(() => {
    let live = true;
    function show() {
      if (live && active.current()) setOpen(true);
    }
    function keydown(event: KeyboardEvent) {
      if (!quickShortcut(event) || document.querySelector("dialog[open]")) return;
      event.preventDefault();
      show();
    }
    window.addEventListener("keydown", keydown);
    const stop =
      "__TAURI_INTERNALS__" in window
        ? listen("kipivo://bot-quick-access", show).catch(() => undefined)
        : undefined;
    return () => {
      live = false;
      window.removeEventListener("keydown", keydown);
      void stop?.then((unlisten) => unlisten?.());
    };
  }, []);
  return (
    <>
      <Button
        variant="secondary"
        size="sm"
        className="h-8 gap-2 border border-border/80 bg-background/80 px-2.5 text-xs text-muted-foreground hover:text-foreground"
        aria-haspopup="dialog"
        aria-keyshortcuts="Meta+K Control+K"
        onClick={() => {
          if (signedIn()) setOpen(true);
        }}
      >
        <span>{t("quick.title")}</span>
        <Kbd size="sm">
          {typeof navigator !== "undefined" && navigator.platform.includes("Mac") ? "⌘K" : "Ctrl K"}
        </Kbd>
      </Button>
      {open && (
        <QuickDialog
          rpc={rpc}
          onClose={() => setOpen(false)}
          onSelect={(link) => {
            setOpen(false);
            if (signedIn()) onOpen(link);
          }}
        />
      )}
    </>
  );
}

function QuickDialog({
  rpc,
  onClose,
  onSelect,
}: {
  rpc: CoreRpcClient;
  onClose: () => void;
  onSelect: (link: BotDestination) => void;
}) {
  const t = useTranslations();
  const ref = useRef<HTMLDialogElement>(null);
  const list = useId();
  const [query, setQuery] = useState("");
  const [data, setData] = useState<BotQuickAccess>();
  const [error, setError] = useState(false);
  const [selection, setSelection] = useState<string>();
  const [attempt, retry] = useState(0);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    dialog.querySelector("input")?.focus();
    return () => dialog.close();
  }, []);
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const result = await rpc.botLibrary.quickAccess({});
        if (live) {
          setData(result);
          setError(false);
        }
      } catch {
        if (live) {
          setData(undefined);
          setError(true);
        }
      }
      if (live) timer = setTimeout(() => void refresh(), 5000);
    }
    void refresh();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [rpc, attempt]);
  const items = data ? quickEntries(data, query) : [];
  const index = Math.max(
    0,
    items.findIndex((i) => i.key === selection),
  );
  const selected = items[index];
  useEffect(() => {
    if (selected) document.getElementById(list + "-" + index)?.scrollIntoView({ block: "nearest" });
  }, [index, selected?.key, list]);
  function choose(item: (typeof items)[number]) {
    onSelect({
      id: crypto.randomUUID(),
      workspaceId: item.workspaceId,
      botId: item.botId,
      ...(item.kind === "run" ? { projectId: item.projectId, runId: item.runId } : {}),
    });
  }
  return (
    <dialog
      ref={ref}
      aria-label={t("quick.title")}
      onCancel={onClose}
      className="m-auto w-[min(34rem,92vw)] overflow-hidden rounded-panel border border-border bg-popover p-0 text-popover-foreground shadow-float backdrop:bg-black/35"
    >
      <div className="flex items-center gap-2 border-b border-border px-4 py-3">
        <input
          type="search"
          role="combobox"
          aria-expanded="true"
          aria-controls={list}
          aria-activedescendant={selected ? list + "-" + index : undefined}
          className="min-w-0 flex-1 bg-transparent text-sm outline-none"
          aria-label={t("quick.search")}
          placeholder={t("quick.search")}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setSelection(undefined);
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || !selected) return;
            if (e.key === "Enter") {
              e.preventDefault();
              choose(selected);
            }
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              setSelection(
                items[(index + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]
                  ?.key,
              );
            }
          }}
        />
        <button
          type="button"
          className="rounded border border-border px-1.5 py-0.5 text-xs text-muted-foreground"
          aria-label={t("cockpit.dismiss")}
          onClick={onClose}
        >
          Esc
        </button>
      </div>
      {error ? (
        <div role="alert" className="flex items-center justify-between p-4 text-sm">
          {t("quick.error")}
          <Button size="sm" variant="secondary" onClick={() => retry((n) => n + 1)}>
            {t("common.refresh")}
          </Button>
        </div>
      ) : (
        !items.length && (
          <p role="status" className="p-6 text-center text-sm text-muted-foreground">
            {t(data ? "quick.empty" : "bot.syncing")}
          </p>
        )
      )}
      <div
        id={list}
        role="listbox"
        aria-label={t("quick.title")}
        className="max-h-[52vh] overflow-auto px-2 py-1"
      >
        {items.map((item, i) => (
          <div key={item.key} role="presentation">
            {item.kind !== items[i - 1]?.kind && (
              <h3 className="px-2 pt-2 pb-1 text-xs font-medium text-muted-foreground">
                {t(item.kind === "chat" ? "quick.chats" : "quick.runs")}
              </h3>
            )}
            <button
              id={list + "-" + i}
              role="option"
              aria-selected={i === index}
              tabIndex={-1}
              type="button"
              onClick={() => choose(item)}
              className="flex w-full items-center justify-between gap-3 rounded-control px-3 py-2 text-left text-sm transition-colors hover:bg-muted aria-selected:bg-accent aria-selected:text-accent-foreground"
            >
              <span className="min-w-0">
                <strong className="block truncate font-medium">{item.botName}</strong>
                <span className="block truncate text-xs text-muted-foreground">
                  {item.kind === "chat"
                    ? [item.modelProfile, ...item.folders].join(" · ")
                    : item.projectName + " · " + item.runId}
                </span>
              </span>
              {item.kind === "run" ? (
                <span className="shrink-0 text-right text-xs">
                  <Badge size="sm" tone={item.status === "awaiting_approval" ? "warning" : "info"}>
                    {item.status === "checking" ? t("quick.checking") : t(`status.${item.status}`)}
                  </Badge>
                  {item.expiresAt && (
                    <span className="mt-0.5 block text-muted-foreground tabular-nums">
                      {t("quick.due")} {new Date(item.expiresAt).toLocaleTimeString()}
                    </span>
                  )}
                </span>
              ) : (
                <span aria-hidden="true">↗</span>
              )}
            </button>
          </div>
        ))}
      </div>
      <p className="border-t border-border px-4 py-2 text-xs text-muted-foreground">
        {t("quick.hint")}
      </p>
    </dialog>
  );
}
