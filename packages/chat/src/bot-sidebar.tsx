import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import type { RpcOutput } from "@kipivo/protocol";
import { Disclosure, Input, Notice } from "@kipivo/ui";
import { BotIcon, Folder01Icon, Icon, PinIcon, Search01Icon } from "@kipivo/ui/icons";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useConsole } from "@kipivo/blocks";
import { consolePaths } from "@kipivo/blocks/console-paths";
import { BotActionsMenu } from "./bot-actions";
import { CreateBot } from "./bot-create";
import { groupBotThreads } from "./workbench-data";

type Bot = RpcOutput["bots"]["list"][number];

export function BotSidebar({
  workspaceId,
  botId,
  search,
  onSearch,
  onNavigate,
}: {
  workspaceId: string;
  botId?: string;
  search: string;
  onSearch: (value: string) => void;
  onNavigate?: () => void;
}) {
  const {
    client,
    navigation: { Link },
  } = useConsole();
  const { t } = useLocale();
  const bots = useQuery(client.queries.bots(workspaceId));
  const projects = useQuery(client.queries.projects(workspaceId));
  const activity = useQuery(client.queries.botActivity(workspaceId));
  const projectNames = new Map(projects.data?.map(({ id, name }) => [id, name]));
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);

  const { groups, running, pending } = groupBotThreads(
    bots.data ?? [],
    projectNames,
    activity.data,
    search,
    now,
  );
  const sections = [
    { key: "working" as const, items: groups.working, label: t(m.botWorking) },
    { key: "settled" as const, items: groups.settled, label: t(m.botSettled) },
    { key: "snoozed" as const, items: groups.snoozed, label: t(m.botSnoozed) },
  ];
  const [sectionOpen, setSectionOpen] = useState({
    working: true,
    settled: true,
    snoozed: false,
  });
  const activeSection = botId
    ? sections.find(({ items }) => items.some(({ id }) => id === botId))?.key
    : undefined;
  const [prevActiveKey, setPrevActiveKey] = useState<string>();
  const activeKey = botId && activeSection ? `${botId}:${activeSection}` : undefined;
  if (activeKey && activeKey !== prevActiveKey) {
    setPrevActiveKey(activeKey);
    if (activeSection && !sectionOpen[activeSection]) {
      setSectionOpen((current) => ({ ...current, [activeSection]: true }));
    }
  }
  const Title = botId ? "h2" : "h1";
  return (
    <>
      <div className="shrink-0 space-y-3 border-b border-border px-3 pt-3 pb-3.5">
        <div className="flex items-center justify-between gap-2">
          <Title className="text-sm font-semibold">{t(m.botTitle)}</Title>
          <CreateBot workspaceId={workspaceId} />
        </div>
        <div className="relative">
          <Icon
            icon={Search01Icon}
            size={15}
            aria-hidden
            className="pointer-events-none absolute top-1/2 start-2.5 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            size="sm"
            type="search"
            aria-label={t(m.botSearch)}
            placeholder={t(m.botSearch)}
            value={search}
            onChange={(event) => onSearch(event.target.value)}
            className="border-border bg-background ps-8 text-xs"
          />
        </div>
      </div>
      <nav
        aria-label={t(m.botConversations)}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-2"
      >
        {bots.isPending ? (
          <p role="status" className="p-2 text-sm text-muted-foreground">
            {t(m.botLoading)}
          </p>
        ) : bots.isError ? (
          <Notice retry={() => void bots.refetch()} retryLabel={t(m.commonTryAgain)}>
            {t(m.botLoadFailed)}
          </Notice>
        ) : (
          <>
            {sections.every(({ items }) => !items.length) && (
              <p className="p-2 text-xs text-muted-foreground">
                {t(search.trim() ? m.botNoMatches : m.botEmpty)}
              </p>
            )}
            {sections.map(
              ({ key, items, label }) =>
                items.length > 0 && (
                  <Disclosure
                    key={key}
                    open={sectionOpen[key]}
                    onToggle={(event) => {
                      const next = event.currentTarget.open;
                      setSectionOpen((current) =>
                        current[key] === next ? current : { ...current, [key]: next },
                      );
                    }}
                    className="mb-2"
                    summaryClassName="gap-1 px-1.5 py-1.5 text-xs font-semibold text-muted-foreground hover:bg-muted"
                    summary={
                      <span className="flex items-center justify-between gap-2">
                        {label}
                        <span className="tabular-nums">{items.length}</span>
                      </span>
                    }
                  >
                    <ul className="mt-0.5 grid gap-0.5">
                      {items.map((bot) => (
                        <BotRow
                          key={bot.id}
                          bot={bot}
                          workspaceId={workspaceId}
                          currentBotId={botId}
                          project={projectNames.get(bot.defaultProjectId ?? "")}
                          running={running.has(bot.id)}
                          pending={pending.has(bot.id)}
                          snoozed={!!bot.snoozedUntil && Date.parse(bot.snoozedUntil) > now}
                          onNavigate={onNavigate}
                        />
                      ))}
                    </ul>
                  </Disclosure>
                ),
            )}
          </>
        )}
      </nav>
      <div className="shrink-0 border-t border-border p-2 lg:hidden">
        <Link
          href={consolePaths.activity(workspaceId)}
          onClick={onNavigate}
          className="block rounded-control px-2 py-1.5 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          {t(m.activityTitle)}
        </Link>
      </div>
    </>
  );
}

function BotRow({
  bot,
  workspaceId,
  currentBotId,
  project,
  running,
  pending,
  snoozed,
  onNavigate,
}: {
  bot: Bot;
  workspaceId: string;
  currentBotId?: string;
  project?: string;
  running: boolean;
  pending: boolean;
  snoozed: boolean;
  onNavigate?: () => void;
}) {
  const {
    navigation: { Link },
  } = useConsole();
  const { t } = useLocale();
  const runtime = [bot.defaultExecutor, bot.defaultModel].filter(Boolean).join(" · ");
  const status = pending ? t(m.approvalStatusPending) : running ? t(m.botWorking) : undefined;
  return (
    <li className="group/thread relative min-w-0">
      <Link
        exact
        href={consolePaths.bot(workspaceId, bot.id)}
        onClick={(event) => {
          if (!(event.metaKey || event.ctrlKey || event.altKey || event.shiftKey)) onNavigate?.();
        }}
        aria-label={bot.name}
        aria-description={[project, runtime, status].filter(Boolean).join(" · ")}
        title={[bot.name, project, runtime, status].filter(Boolean).join(" · ")}
        className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-start gap-2 rounded-control px-2 py-2.5 pe-9 hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring aria-[current=page]:bg-accent aria-[current=page]:text-accent-foreground"
      >
        <Icon icon={BotIcon} size={17} aria-hidden className="mt-0.5 shrink-0" />
        <span className="grid min-w-0 gap-0.5">
          <span className="flex min-w-0 items-center gap-1.5 text-sm font-semibold">
            <span className="truncate">{bot.name}</span>
            {bot.pinnedAt && (
              <Icon
                icon={PinIcon}
                size={12}
                aria-hidden
                className="shrink-0 text-muted-foreground"
              />
            )}
            {status && (
              <span
                aria-hidden
                className={`size-1.5 shrink-0 rounded-full ${pending ? "bg-warning" : "bg-success"}`}
              />
            )}
          </span>
          {project && (
            <span className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
              <Icon icon={Folder01Icon} size={12} aria-hidden className="shrink-0" />
              <span className="truncate">{project}</span>
            </span>
          )}
          <span className="truncate text-xs text-muted-foreground">{runtime}</span>
        </span>
      </Link>
      <BotActionsMenu
        bot={bot}
        workspaceId={workspaceId}
        currentBotId={currentBotId}
        snoozed={snoozed}
        onNavigate={onNavigate}
        triggerClassName="absolute end-1 top-1.5 size-7 px-0 text-muted-foreground hover:text-foreground focus-visible:opacity-100 pointer-fine:opacity-0 group-focus-within/thread:opacity-100 group-hover/thread:opacity-100 data-popup-open:opacity-100"
      />
    </li>
  );
}
