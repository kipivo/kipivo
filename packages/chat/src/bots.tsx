import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { Notice, Popover, PopoverContent, PopoverTitle } from "@kipivo/ui";
import { useQuery } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { BotConversation } from "./bot-conversation";
import { BotListToggle } from "./bot-conversation-header";
import { BotSidebar } from "./bot-sidebar";
import { useConsole } from "@kipivo/blocks";
import { useWorkbenchMedia } from "./workbench-media";

export function BotsShell({
  workspaceId,
  botId,
  children,
}: {
  workspaceId: string;
  botId?: string;
  children: ReactNode;
}) {
  const { t } = useLocale();
  const [expandedBot, setExpandedBot] = useState<string>();
  const [search, setSearch] = useState("");
  const wide = useWorkbenchMedia("threads");
  const popup = !!botId && !wide;
  return (
    <Popover
      open={popup && expandedBot === botId}
      onOpenChange={(open) => setExpandedBot(open ? botId : undefined)}
    >
      <div className="grid min-h-0 min-w-0 flex-1 grid-rows-[minmax(0,1fr)] lg:grid-cols-[14rem_minmax(0,1fr)] xl:grid-cols-[15rem_minmax(0,1fr)]">
        <aside
          className={`${botId ? "hidden lg:flex" : "flex"} min-h-0 min-w-0 flex-col bg-card lg:border-e lg:border-border`}
          aria-label={t(m.botTitle)}
        >
          <BotSidebar
            workspaceId={workspaceId}
            botId={botId}
            search={search}
            onSearch={setSearch}
          />
        </aside>
        {popup && (
          <PopoverContent
            align="end"
            className="flex h-[min(36rem,var(--available-height))] w-72 min-w-0 flex-col overflow-hidden p-0"
          >
            <PopoverTitle className="sr-only">{t(m.botConversations)}</PopoverTitle>
            <BotSidebar
              workspaceId={workspaceId}
              botId={botId}
              search={search}
              onSearch={setSearch}
              onNavigate={() => setExpandedBot(undefined)}
            />
          </PopoverContent>
        )}
        {children}
      </div>
    </Popover>
  );
}

export function BotsEmpty({ workspaceId }: { workspaceId: string }) {
  const { client } = useConsole();
  const { t } = useLocale();
  const bots = useQuery(client.queries.bots(workspaceId));
  return (
    <section className="grid min-h-0 content-center gap-1 p-6 text-center max-lg:hidden">
      <h2 className="text-lg font-semibold tracking-tight">{t(m.botConversations)}</h2>
      <p className="text-sm text-muted-foreground">
        {bots.data?.length ? t(m.botSelect) : t(m.botCreateHint)}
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
  const { t } = useLocale();
  const bot = useQuery(client.queries.bot(workspaceId, botId));
  if (bot.data?.workspaceId === workspaceId)
    return <BotConversation key={`${workspaceId}:${botId}`} bot={bot.data} focus={focus} />;
  return (
    <section className="min-w-0 p-3">
      <BotListToggle />
      {bot.isError ? (
        <Notice retry={() => void bot.refetch()} retryLabel={t(m.commonTryAgain)}>
          {t(m.botLoadConversationFailed)}
        </Notice>
      ) : (
        <Notice>{t(bot.isPending ? m.botLoadingConversation : m.botOutsideWorkspace)}</Notice>
      )}
    </section>
  );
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
