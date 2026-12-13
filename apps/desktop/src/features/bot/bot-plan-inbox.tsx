import { assistantUpdates } from "../../lib/assistant-inbox";
import type { BotDestination } from "../../lib/bot-types";
import { sessionValid, type CoreRpcClient } from "@kipivo/client";
import { useTranslations } from "@kipivo/i18n/desktop";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Badge, Button } from "@kipivo/ui/web";
import { useEffect, useRef, useState } from "react";

type SignalLink = BotDestination & {
  botName: string;
  subject: string;
  assistantEventId: string;
  kind: Awaited<ReturnType<CoreRpcClient["assistant"]["notices"]>>[number]["kind"];
};
export type BotReportLink = Awaited<ReturnType<CoreRpcClient["botPlans"]["inbox"]>>[number];

export function BotPlanInbox({
  rpc,
  expiresAt,
  onOpen,
}: {
  rpc: CoreRpcClient;
  expiresAt: string;
  onOpen: (link: BotDestination) => void;
}) {
  const t = useTranslations();
  const title = t("plans.notification"),
    assistantTitle = t("assistant.notification");
  const [items, setItems] = useState<BotReportLink[]>([]);
  const [signals, setSignals] = useState<SignalLink[]>([]);
  const [expanded, setExpanded] = useState(false);
  const [error, setError] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const navigate = useRef(onOpen);
  useEffect(() => {
    if (!expanded) return;
    function onPointerDown(event: PointerEvent) {
      if (!containerRef.current?.contains(event.target as Node)) setExpanded(false);
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") setExpanded(false);
    }
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [expanded]);
  navigate.current = onOpen;
  const visitSignal = useRef<(link: SignalLink) => void>(() => {});
  const open = useRef<(link: BotReportLink) => void>(() => {});
  useEffect(() => {
    let live = true;
    const api = rpc.botPlans;
    const notices = new Map<string, Notification>();
    const signedIn = () => live && sessionValid(expiresAt);
    async function visit(link: BotReportLink) {
      if (!signedIn()) return;
      try {
        const current = await api.read({
          workspaceId: link.workspaceId,
          botId: link.botId,
          receiptId: link.id,
        });
        if (!signedIn()) return;
        setItems((list) => list.filter((item) => item.id !== link.id));
        setExpanded(false);
        notices.get(link.id)?.close?.();
        if (
          current.threadId !== link.threadId ||
          current.projectId !== link.projectId ||
          !current.findings.some((f) => !f.resolved)
        )
          return;
        if ("__TAURI_INTERNALS__" in window) {
          const main = getCurrentWindow();
          if (main.label !== "main") return;
          await main.show();
          await main.setFocus();
        } else window.focus();
        if (!signedIn()) return;
        navigate.current(link);
      } catch {
        if (signedIn()) setError(true);
      }
    }
    open.current = (link) => {
      void visit(link);
    };
    async function visitAssistant(link: SignalLink) {
      if (!signedIn()) return;
      try {
        const pending = await rpc.assistant.notices({ active: true, claim: false });
        if (
          !signedIn() ||
          !pending.some(
            (e) =>
              e.workspaceId === link.workspaceId &&
              e.botId === link.botId &&
              e.id === link.assistantEventId,
          )
        )
          return;
        if ("__TAURI_INTERNALS__" in window) {
          const main = getCurrentWindow();
          if (main.label !== "main") return;
          await main.show();
          await main.setFocus();
        } else window.focus();
        if (signedIn()) {
          setExpanded(false);
          navigate.current({
            workspaceId: link.workspaceId,
            botId: link.botId,
            tab: "assistant",
            id: crypto.randomUUID(),
            assistantEventId: link.assistantEventId,
          });
        }
      } catch {
        if (signedIn()) setError(true);
      }
    }
    visitSignal.current = (link) => void visitAssistant(link);
    let loading = false,
      again = false,
      signature = "";
    function refresh() {
      if (loading) again = true;
      else void poll();
    }
    async function poll() {
      if (loading || !signedIn()) return;
      loading = true;
      try {
        const claim = typeof Notification !== "undefined" && Notification.permission === "granted";
        const active = document.hasFocus() && document.visibilityState === "visible";
        const links = await api.inbox({ claim, active });
        if (!signedIn()) return;
        const pending = await rpc.assistant.notices({ active, claim, includeUnclaimed: true });
        if (!signedIn()) return;
        const signals: SignalLink[] = pending.map((e) => ({
          assistantEventId: e.id,
          botName: e.botName,
          subject: e.subject,
          kind: e.kind,
          id: e.id,
          botId: e.botId,
          workspaceId: e.workspaceId,
          tab: "assistant",
        }));
        setSignals(signals);
        const next = JSON.stringify(signals.map((e) => [e.botId, e.id]));
        if (next !== signature) {
          signature = next;
          assistantUpdates.dispatchEvent(new Event("changed"));
        }
        for (const [index, link] of signals.entries()) {
          if (!pending[index]?.claimed) continue;
          const notice = new Notification(assistantTitle);
          const key = link.botId + link.id;
          notices.set(key, notice);
          notice.onclose = () => notices.delete(key);
          notice.onclick = () => {
            notice.close();
            void visitAssistant(link);
          };
        }
        if (!signedIn()) return;
        setItems(links);
        setError(false);
        const unread = new Set([
          ...links.map((item) => item.id),
          ...signals.map((e) => e.botId + e.id),
        ]);
        for (const [id, n] of notices)
          if (!unread.has(id)) {
            n.close?.();
            notices.delete(id);
          }
        for (const link of links) {
          if (!link.claimed) continue;
          // Never expose a Bot name, folder, conversation title or task text on a lock screen.
          const notice = new Notification(`${title} (${link.count})`);
          notices.set(link.id, notice);
          notice.onclose = () => notices.delete(link.id);
          notice.onclick = () => {
            notice.close?.();
            void visit(link);
          };
        }
      } catch {
        if (signedIn()) setError(true);
      } finally {
        loading = false;
        if (again && signedIn()) {
          again = false;
          void poll();
        }
      }
    }
    void poll();
    assistantUpdates.addEventListener("refresh", refresh);
    const timer = setInterval(() => void poll(), 15_000);
    return () => {
      live = false;
      assistantUpdates.removeEventListener("refresh", refresh);
      clearInterval(timer);
      for (const n of notices.values()) n.close?.();
    };
  }, [rpc, expiresAt, title, assistantTitle]);
  if (!items.length && !signals.length && !error) return null;
  return (
    <div ref={containerRef} className="relative">
      <Button
        size="sm"
        variant="secondary"
        className="h-8 gap-1.5 border border-border/80 bg-background/80"
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
      >
        <span>{t("plans.unread")}</span>
        <Badge size="sm" tone="warning">
          {items.length + signals.length}
        </Badge>
      </Button>
      {expanded && (
        <section
          aria-label={t("plans.unread")}
          className="absolute right-0 top-full z-50 mt-2 max-h-80 w-80 max-w-[90vw] space-y-1 overflow-auto rounded-panel border border-border bg-popover p-2 text-sm text-popover-foreground shadow-float"
        >
          {error && <p role="alert">{t("plans.error")}</p>}
          {signals.map((link) => (
            <Button
              key={link.botId + link.id}
              variant="ghost"
              size="sm"
              className="h-auto w-full justify-start py-2 text-left"
              onClick={() => visitSignal.current(link)}
            >
              <span className="min-w-0 flex-1">
                <span className="flex gap-2">
                  <span className="truncate">{link.botName}</span>
                  <span className="ml-auto shrink-0 text-muted-foreground">
                    {t(`assistant.kinds.${link.kind}`)}
                  </span>
                </span>
                <span className="block truncate text-xs text-muted-foreground">{link.subject}</span>
              </span>
            </Button>
          ))}
          {items.map((link) => (
            <Button
              key={link.id}
              variant="ghost"
              size="sm"
              className="w-full justify-between"
              onClick={() => open.current(link)}
            >
              <span className="mr-auto min-w-0 truncate">{link.botName}</span>
              <span className="ml-2 shrink-0 text-muted-foreground">
                {t("plans.report")} · {link.count}
              </span>
            </Button>
          ))}
        </section>
      )}
    </div>
  );
}
