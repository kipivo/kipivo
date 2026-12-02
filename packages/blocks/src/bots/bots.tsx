import type { RpcInput } from "@kipivo/protocol";
import { Button, Disclosure, Notice } from "@kipivo/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createContext, useContext, useEffect, useId, useState, type ReactNode } from "react";
import { BotConversation } from "./bot-conversation";
import { CreateBot } from "./bot-create";
import { useMessages } from "../shared";
import { useConsole } from "../console";
import { consolePaths } from "../console-paths";

export type BotListControl = {
  open: boolean;
  sidebarId: string;
  toggle: () => void;
};

const BotListControlContext = createContext<BotListControl | null>(null);

export function useBotListControl() {
  return useContext(BotListControlContext);
}

export function BotsShell({
  workspaceId,
  botId,
  children,
}: {
  workspaceId: string;
  botId?: string;
  children: ReactNode;
}) {
  const {
    client,
    navigation: { Link },
  } = useConsole();
  const { t } = useMessages();
  const bots = useQuery(client.queries.bots(workspaceId));
  const [expandedBot, setExpandedBot] = useState<string>();
  const cache = useQueryClient();
  const organize = useMutation({
    mutationFn: (input: RpcInput["bots"]["organize"]) => client.rpc.bots.organize(input),
    onSuccess: (item) => {
      void cache.invalidateQueries({ queryKey: client.queries.bots(workspaceId).queryKey });
      void cache.invalidateQueries({ queryKey: client.queries.bot(workspaceId, item.id).queryKey });
    },
  });
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  const visible = (bots.data ?? []).filter(
    ({ snoozedUntil }) => !snoozedUntil || Date.parse(snoozedUntil) <= now,
  );
  const snoozed = (bots.data ?? []).filter(
    ({ snoozedUntil }) => snoozedUntil && Date.parse(snoozedUntil) > now,
  );
  function botLink(bot: NonNullable<typeof bots.data>[number], deferred: boolean) {
    const pinLabel = t(bot.pinnedAt ? "bot.unpin" : "bot.pin");
    const snoozeLabel = t(deferred ? "bot.unsnooze" : "bot.snooze");
    return (
      <li key={bot.id} className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-1">
        <Link
          exact
          href={consolePaths.bot(workspaceId, bot.id)}
          className="block rounded-control px-2.5 py-2 text-sm font-medium wrap-anywhere hover:bg-muted focus-visible:outline-2 focus-visible:outline-primary aria-[current=page]:bg-accent aria-[current=page]:text-primary"
        >
          {bot.name}
        </Link>
        <span className="flex gap-0.5">
          <Button
            size="sm"
            variant="ghost"
            className="w-7 px-0"
            title={pinLabel}
            aria-label={pinLabel}
            aria-pressed={!!bot.pinnedAt}
            disabled={organize.isPending}
            onClick={() => organize.mutate({ botId: bot.id, pinned: !bot.pinnedAt })}
          >
            <span aria-hidden>{bot.pinnedAt ? "★" : "☆"}</span>
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="w-7 px-0"
            title={snoozeLabel}
            aria-label={snoozeLabel}
            disabled={organize.isPending}
            onClick={() =>
              organize.mutate({
                botId: bot.id,
                snoozedUntil: deferred ? null : new Date(Date.now() + 3_600_000).toISOString(),
              })
            }
          >
            <span aria-hidden>{deferred ? "↩" : "◷"}</span>
          </Button>
        </span>
      </li>
    );
  }
  const sidebarId = useId();
  const open = expandedBot === botId;
  const listControl: BotListControl | null = botId
    ? { open, sidebarId, toggle: () => setExpandedBot(open ? undefined : botId) }
    : null;
  return (
    <BotListControlContext.Provider value={listControl}>
      <div
        className={`grid min-w-0 items-start gap-3 ${botId ? "2xl:grid-cols-[minmax(10rem,12rem)_minmax(0,1fr)]" : "lg:grid-cols-[minmax(10rem,13rem)_minmax(0,1fr)]"}`}
      >
        <aside
          id={sidebarId}
          className={`min-w-0 overflow-hidden rounded-panel border border-border bg-card ${botId && !open ? "max-2xl:hidden" : ""}`}
          aria-label={t("bot.title")}
        >
          <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-3">
            {botId ? (
              <h2 className="font-semibold">{t("bot.title")}</h2>
            ) : (
              <h1 className="font-semibold">{t("bot.title")}</h1>
            )}
            <CreateBot workspaceId={workspaceId} />
          </div>
          {bots.isPending ? (
            <p role="status" className="p-3 text-sm text-muted-foreground">
              {t("bot.loading")}
            </p>
          ) : bots.isError ? (
            <Notice retry={() => void bots.refetch()} retryLabel={t("common.tryAgain")}>
              {t("bot.loadFailed")}
            </Notice>
          ) : bots.data.length === 0 ? (
            <p className="p-3 text-sm text-muted-foreground">{t("bot.empty")}</p>
          ) : (
            <nav
              aria-label={t("bot.conversations")}
              className="max-h-32 overflow-auto p-2 overscroll-contain sm:max-h-[44rem]"
            >
              {organize.isError && (
                <p role="alert" className="p-2 text-sm text-destructive">
                  {t("bot.organizeFailed")}
                </p>
              )}
              <ul className="grid gap-1">{visible.map((item) => botLink(item, false))}</ul>
              {!!snoozed.length && (
                <Disclosure
                  className="mt-2 border-t border-border pt-2"
                  summaryClassName="px-2 py-1 text-sm text-muted-foreground"
                  summary={t("bot.snoozed")}
                >
                  <ul className="mt-1 grid gap-1">{snoozed.map((item) => botLink(item, true))}</ul>
                </Disclosure>
              )}
              <Link
                href={consolePaths.activity(workspaceId)}
                className="mt-2 block rounded-control px-2.5 py-2 text-sm font-medium text-muted-foreground hover:bg-muted"
              >
                {t("activity.title")}
              </Link>
            </nav>
          )}
        </aside>
        {children}
      </div>
    </BotListControlContext.Provider>
  );
}

export function BotsEmpty({ workspaceId }: { workspaceId: string }) {
  const { client } = useConsole();
  const { t } = useMessages();
  const bots = useQuery(client.queries.bots(workspaceId));
  return (
    <section className="grid min-h-56 content-center gap-1 rounded-panel border border-border bg-card p-5 text-center">
      <h2 className="text-lg font-semibold tracking-tight">{t("bot.conversations")}</h2>
      <p className="text-sm text-muted-foreground">
        {bots.data?.length ? t("bot.select") : t("bot.createHint")}
      </p>
    </section>
  );
}

export function BotConversationView({
  workspaceId,
  botId,
  focus,
}: {
  workspaceId: string;
  botId: string;
  focus?: string;
}) {
  const { client } = useConsole();
  const { t } = useMessages();
  const bot = useQuery(client.queries.bot(workspaceId, botId));
  if (bot.isPending) return <Notice>{t("bot.loadingConversation")}</Notice>;
  if (bot.isError)
    return (
      <Notice retry={() => void bot.refetch()} retryLabel={t("common.tryAgain")}>
        {t("bot.loadConversationFailed")}
      </Notice>
    );
  if (bot.data.workspaceId !== workspaceId) return <Notice>{t("bot.outsideWorkspace")}</Notice>;
  return <BotConversation key={`${workspaceId}:${botId}`} bot={bot.data} focus={focus} />;
}

export function Bots({
  workspaceId,
  botId,
  focus,
}: {
  workspaceId: string;
  botId?: string;
  focus?: string;
}) {
  return (
    <BotsShell workspaceId={workspaceId} botId={botId}>
      {botId ? (
        <BotConversationView workspaceId={workspaceId} botId={botId} focus={focus} />
      ) : (
        <BotsEmpty workspaceId={workspaceId} />
      )}
    </BotsShell>
  );
}
