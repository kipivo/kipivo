import { sessionValid, type CoreRpcClient } from "@kipivo/client";
import { useTranslations } from "@kipivo/i18n/desktop";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Button } from "@kipivo/ui/web";
import { useEffect, useRef, useState } from "react";

export type BotReportLink = Awaited<ReturnType<CoreRpcClient["botPlans"]["inbox"]>>[number];

export function BotPlanInbox({
  rpc,
  expiresAt,
  onOpen,
}: {
  rpc: CoreRpcClient;
  expiresAt: string;
  onOpen: (link: BotReportLink) => void;
}) {
  const t = useTranslations();
  const title = t("plans.notification");
  const [items, setItems] = useState<BotReportLink[]>([]);
  const [expanded, setExpanded] = useState(false);
  const [error, setError] = useState(false);
  const navigate = useRef(onOpen);
  navigate.current = onOpen;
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
    let loading = false;
    async function poll() {
      if (loading || !signedIn()) return;
      loading = true;
      try {
        const claim = typeof Notification !== "undefined" && Notification.permission === "granted";
        const links = await api.inbox({ claim });
        if (!signedIn()) return;
        setItems(links);
        setError(false);
        const unread = new Set(links.map((item) => item.id));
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
      }
    }
    void poll();
    const timer = setInterval(() => void poll(), 15_000);
    return () => {
      live = false;
      clearInterval(timer);
      for (const n of notices.values()) n.close?.();
    };
  }, [rpc, expiresAt, title]);
  if (!items.length && !error) return null;
  return (
    <div className="relative">
      <Button
        size="sm"
        variant="secondary"
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
      >
        {t("plans.unread")} · {items.length}
      </Button>
      {expanded && (
        <section
          aria-label={t("plans.unread")}
          className="absolute right-0 top-full z-50 mt-2 max-h-80 w-64 space-y-1 overflow-auto rounded-lg border border-border bg-card p-2 text-sm shadow-md"
        >
          {error && <p role="alert">{t("plans.error")}</p>}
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
