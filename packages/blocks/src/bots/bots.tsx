import { Button, Notice } from "@kipivo/ui";
import { useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { BotConversation } from "./bot-conversation";
import { CreateBot } from "./bot-create";
import { useMessages } from "../shared";
import { useConsole } from "../console";
import { consolePaths } from "../console-paths";

export function Bots({ workspaceId, botId }: { workspaceId: string; botId?: string }) {
  const {
    client,
    navigation: { Link },
  } = useConsole();
  const { t } = useMessages();
  const bots = useQuery(client.queries.bots(workspaceId));
  const [expandedBot, setExpandedBot] = useState<string>();
  const sidebarId = useId();
  const open = expandedBot === botId;
  return (
    <div
      className={`grid min-w-0 items-start gap-3 ${botId ? "2xl:grid-cols-[minmax(10rem,12rem)_minmax(0,1fr)]" : "lg:grid-cols-[minmax(10rem,13rem)_minmax(0,1fr)]"}`}
    >
      {botId && (
        <Button
          variant="secondary"
          size="sm"
          type="button"
          className="justify-self-start 2xl:hidden"
          aria-expanded={open}
          aria-controls={sidebarId}
          onClick={() => setExpandedBot(open ? undefined : botId)}
        >
          {t("bot.listToggle")}
        </Button>
      )}
      <aside
        id={sidebarId}
        className={`min-w-0 overflow-hidden rounded-panel border border-line bg-panel ${botId && !open ? "max-2xl:hidden" : ""}`}
        aria-label={t("bot.title")}
      >
        <div className="flex items-center justify-between gap-2 border-b border-line px-3 py-3">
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
            <ul className="flex flex-wrap gap-1 sm:grid">
              {bots.data.map((bot) => (
                <li key={bot.id} className="min-w-0">
                  <Link
                    exact
                    href={consolePaths.bot(workspaceId, bot.id)}
                    className="block rounded-control px-2.5 py-2 text-sm font-medium wrap-anywhere hover:bg-raised focus-visible:outline-2 focus-visible:outline-primary aria-[current=page]:bg-accent-soft aria-[current=page]:text-primary"
                  >
                    {bot.name}
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
        )}
      </aside>
      {botId ? (
        <SelectedBot key={`${workspaceId}:${botId}`} workspaceId={workspaceId} botId={botId} />
      ) : (
        <section className="grid min-h-56 content-center gap-1 rounded-panel border border-line bg-panel p-5 text-center">
          <h2 className="text-lg font-semibold tracking-tight">{t("bot.conversations")}</h2>
          <p className="text-sm text-muted-foreground">
            {bots.data?.length ? t("bot.select") : t("bot.createHint")}
          </p>
        </section>
      )}
    </div>
  );
}

function SelectedBot({ workspaceId, botId }: { workspaceId: string; botId: string }) {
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
  return <BotConversation bot={bot.data} />;
}
