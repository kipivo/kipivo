import { useLocale } from "@kipivo/i18n";
import { actionErrorMessage } from "@kipivo/i18n/errors";
import * as m from "@kipivo/i18n/messages";
import { Badge, Button, Notice, useToast } from "@kipivo/ui";
import {
  Add01Icon,
  ArrowUpRight01Icon,
  Cancel01Icon,
  ClipboardIcon,
  Database01Icon,
  File01Icon,
  GitPullRequestIcon,
  Globe02Icon,
  Icon,
  PaintBoardIcon,
  Plug01Icon,
  Pulse01Icon,
  PuzzleIcon,
  Search01Icon,
  SentIcon,
  Shield01Icon,
  TaskDone01Icon,
  Wrench01Icon,
} from "@kipivo/ui/icons";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { consolePaths } from "../console-paths";
import { useConsole } from "./context";

type CategoryId = "featured" | "engineering" | "productivity";
type SectionTab = "plugins" | "skills";

const categories = [
  { id: "featured", label: m.pluginsCategoryFeatured },
  { id: "engineering", label: m.pluginsCategoryEngineering },
  { id: "productivity", label: m.pluginsCategoryProductivity },
] as const;

const pluginCatalog = [
  {
    id: "github",
    name: "GitHub",
    category: "featured",
    icon: GitPullRequestIcon,
    tone: "bg-foreground/8 text-foreground",
    description: m.pluginDescGithub,
  },
  {
    id: "slack",
    name: "Slack",
    category: "featured",
    icon: SentIcon,
    tone: "bg-info/12 text-info",
    description: m.pluginDescSlack,
  },
  {
    id: "figma",
    name: "Figma",
    category: "featured",
    icon: PaintBoardIcon,
    tone: "bg-destructive/10 text-destructive",
    description: m.pluginDescFigma,
  },
  {
    id: "linear",
    name: "Linear",
    category: "featured",
    icon: TaskDone01Icon,
    tone: "bg-accent text-accent-foreground",
    description: m.pluginDescLinear,
  },
  {
    id: "sentry",
    name: "Sentry",
    category: "engineering",
    icon: Shield01Icon,
    tone: "bg-destructive/10 text-destructive",
    description: m.pluginDescSentry,
  },
  {
    id: "postgres",
    name: "PostgreSQL",
    category: "engineering",
    icon: Database01Icon,
    tone: "bg-info/12 text-info",
    description: m.pluginDescPostgres,
  },
  {
    id: "cloudflare",
    name: "Cloudflare",
    category: "engineering",
    icon: Globe02Icon,
    tone: "bg-warning/15 text-warning",
    description: m.pluginDescCloudflare,
  },
  {
    id: "datadog",
    name: "Datadog",
    category: "engineering",
    icon: Pulse01Icon,
    tone: "bg-accent text-accent-foreground",
    description: m.pluginDescDatadog,
  },
  {
    id: "notion",
    name: "Notion",
    category: "productivity",
    icon: File01Icon,
    tone: "bg-foreground/8 text-foreground",
    description: m.pluginDescNotion,
  },
  {
    id: "feishu",
    name: "Feishu / Lark",
    category: "productivity",
    icon: SentIcon,
    tone: "bg-success/12 text-success",
    description: m.pluginDescFeishu,
  },
  {
    id: "google-drive",
    name: "Google Drive",
    category: "productivity",
    icon: ClipboardIcon,
    tone: "bg-warning/15 text-warning",
    description: m.pluginDescGoogleDrive,
  },
  {
    id: "jira",
    name: "Jira",
    category: "productivity",
    icon: TaskDone01Icon,
    tone: "bg-info/12 text-info",
    description: m.pluginDescJira,
  },
] as const;

export function Plugins({ workspaceId }: { workspaceId: string }) {
  const {
    client,
    navigation: { Link },
  } = useConsole();
  const { t, locale } = useLocale();
  const toast = useToast();

  const [tab, setTab] = useState<SectionTab>("plugins");
  const [category, setCategory] = useState<"all" | CategoryId>("all");
  const [search, setSearch] = useState("");

  const mcpQuery = useQuery({
    queryKey: ["mcp", "workspace", workspaceId],
    queryFn: ({ signal }) => client.rpc.mcp.list({ workspaceId }, { signal }),
  });
  const skillsQuery = useQuery(client.queries.skills(workspaceId));

  const installedServers = mcpQuery.data ?? [];
  const workspaceSkills = skillsQuery.data ?? [];

  const term = search.trim().toLocaleLowerCase();
  const visibleGroups = categories
    .filter((group) => category === "all" || group.id === category)
    .map((group) => ({
      ...group,
      items: pluginCatalog.filter((item) => {
        if (item.category !== group.id) return false;
        if (!term) return true;
        return (
          item.name.toLocaleLowerCase().includes(term) ||
          t(item.description).toLocaleLowerCase().includes(term)
        );
      }),
    }))
    .filter((group) => group.items.length > 0);

  return (
    <section
      aria-label={t(m.pluginsTitle)}
      className="grid min-h-[min(46rem,calc(100dvh-8.5rem))] grid-cols-1 overflow-hidden rounded-panel border border-border bg-card lg:grid-cols-[15.5rem_minmax(0,1fr)]"
    >
      <aside className="flex min-h-0 flex-col border-b border-border bg-muted/20 lg:border-e lg:border-b-0">
        <div className="grid gap-1 px-3 pt-3.5 pb-3">
          <div className="px-2 pb-1.5 text-sm font-semibold tracking-tight text-foreground">
            {t(m.pluginsCustomize)}
          </div>
          <button
            type="button"
            onClick={() => setTab("plugins")}
            className={`flex h-9 items-center gap-2.5 rounded-control px-2.5 text-sm font-medium transition-colors ${
              tab === "plugins"
                ? "bg-accent text-foreground"
                : "text-muted-foreground hover:bg-muted/70 hover:text-foreground"
            }`}
          >
            <Icon icon={PuzzleIcon} size={15} aria-hidden />
            <span>{t(m.pluginsTitle)}</span>
          </button>
          <button
            type="button"
            onClick={() => setTab("skills")}
            className={`flex h-9 items-center gap-2.5 rounded-control px-2.5 text-sm font-medium transition-colors ${
              tab === "skills"
                ? "bg-accent text-foreground"
                : "text-muted-foreground hover:bg-muted/70 hover:text-foreground"
            }`}
          >
            <Icon icon={Wrench01Icon} size={15} aria-hidden />
            <span>{t(m.pluginsSkills)}</span>
            {workspaceSkills.length > 0 && (
              <span className="ms-auto text-xs tabular-nums text-muted-foreground">
                {workspaceSkills.length}
              </span>
            )}
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto border-t border-border px-3 py-3">
          <p className="px-2 pb-1.5 text-xs font-medium text-muted-foreground">
            {t(m.pluginsInstalled)}
          </p>
          {mcpQuery.isPending ? (
            <p role="status" className="px-2 py-1 text-xs text-muted-foreground">
              {t(m.mobileLoading)}
            </p>
          ) : mcpQuery.isError ? (
            <div className="grid gap-1.5 px-2 py-1">
              <p role="alert" className="text-xs text-destructive">
                {actionErrorMessage(mcpQuery.error, locale)}
              </p>
              <Button
                size="sm"
                variant="ghost"
                className="h-7 w-fit px-2 text-xs"
                onClick={() => void mcpQuery.refetch()}
              >
                {t(m.botSettingsRefresh)}
              </Button>
            </div>
          ) : installedServers.length === 0 ? (
            <p className="px-2 py-1 text-xs text-muted-foreground">{t(m.pluginsInstalledEmpty)}</p>
          ) : (
            <ul role="list" className="grid gap-0.5">
              {installedServers.map((server) => (
                <li key={server.id}>
                  <Link
                    href={consolePaths.integrations(workspaceId)}
                    className="flex h-8 items-center gap-2 rounded-control px-2 text-xs font-medium text-foreground transition-colors hover:bg-muted/70"
                  >
                    <Icon
                      icon={Plug01Icon}
                      size={13}
                      aria-hidden
                      className="shrink-0 text-muted-foreground"
                    />
                    <span className="min-w-0 flex-1 truncate">{server.name}</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>
      </aside>

      <div className="min-h-0 min-w-0 flex-1 overflow-y-auto bg-background/60 px-5 py-6 sm:px-8 sm:py-8">
        {tab === "plugins" ? (
          <div className="mx-auto grid w-full max-w-4xl gap-6">
            <header className="flex flex-wrap items-start justify-between gap-4">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h1 className="text-xl font-semibold tracking-tight text-foreground">
                    {t(m.pluginsTitle)}
                  </h1>
                  <Badge tone="neutral">{t(m.pluginsComingSoon)}</Badge>
                </div>
                <p className="mt-1 text-sm text-muted-foreground">{t(m.pluginsSubtitle)}</p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <div className="flex h-9 w-full min-w-44 items-center gap-2 rounded-full border border-border bg-card px-3 focus-within:border-ring sm:w-56">
                  <Icon
                    icon={Search01Icon}
                    size={15}
                    aria-hidden
                    className="shrink-0 text-muted-foreground"
                  />
                  <input
                    type="search"
                    aria-label={t(m.pluginsSearchPlaceholder)}
                    placeholder={t(m.pluginsSearchPlaceholder)}
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                    className="min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground [&::-webkit-search-cancel-button]:hidden"
                  />
                  {search && (
                    <button
                      type="button"
                      aria-label={t(m.approvalCancel)}
                      onClick={() => setSearch("")}
                      className="flex size-5 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground"
                    >
                      <Icon icon={Cancel01Icon} size={13} aria-hidden />
                    </button>
                  )}
                </div>
                <Link
                  href={consolePaths.integrations(workspaceId)}
                  className="inline-flex h-9 items-center gap-1.5 rounded-full bg-primary px-3.5 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
                >
                  <span>{t(m.pluginsManageMcp)}</span>
                  <Icon icon={ArrowUpRight01Icon} size={14} aria-hidden />
                </Link>
              </div>
            </header>

            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  ["all", m.pluginsFilterAll],
                  ...categories.map((item) => [item.id, item.label] as const),
                ] as const
              ).map(([id, label]) => {
                const active = category === id;
                return (
                  <button
                    key={id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setCategory(id)}
                    className={`rounded-full px-3 py-1 text-xs font-medium transition-colors ${
                      active
                        ? "bg-foreground text-background"
                        : "bg-muted/70 text-muted-foreground hover:bg-muted hover:text-foreground"
                    }`}
                  >
                    {t(label)}
                  </button>
                );
              })}
            </div>

            <p className="rounded-control border border-border bg-muted/35 px-4 py-2.5 text-xs leading-relaxed text-muted-foreground">
              {t(m.pluginsPlaceholderBanner)}
            </p>

            {visibleGroups.length === 0 ? (
              <p className="py-10 text-center text-sm text-muted-foreground">
                {t(m.pluginsSearchEmpty)}
              </p>
            ) : (
              <div className="grid gap-7">
                {visibleGroups.map((group) => (
                  <section key={group.id} className="grid gap-3">
                    <h2 className="text-sm font-semibold tracking-tight text-foreground">
                      {t(group.label)}
                    </h2>
                    <div className="grid gap-x-6 gap-y-2 sm:grid-cols-2">
                      {group.items.map((plugin) => (
                        <div
                          key={plugin.id}
                          className="group flex items-center gap-3 rounded-panel px-2.5 py-2.5 transition-colors hover:bg-muted/50"
                        >
                          <span
                            className={`flex size-10 shrink-0 items-center justify-center rounded-xl border border-border/70 ${plugin.tone}`}
                          >
                            <Icon icon={plugin.icon} size={18} strokeWidth={1.75} aria-hidden />
                          </span>
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-sm font-medium text-foreground">
                              {plugin.name}
                            </p>
                            <p className="truncate text-xs text-muted-foreground">
                              {t(plugin.description)}
                            </p>
                          </div>
                          <Button
                            size="sm"
                            variant="ghost"
                            className="size-8 shrink-0 rounded-full px-0 text-muted-foreground hover:bg-card hover:text-foreground"
                            aria-label={`${plugin.name} — ${t(m.pluginsComingSoon)}`}
                            title={t(m.pluginsComingSoon)}
                            onClick={() =>
                              toast({
                                title: t(m.pluginsComingSoonToast, { name: plugin.name }),
                              })
                            }
                          >
                            <Icon icon={Add01Icon} size={16} aria-hidden />
                          </Button>
                        </div>
                      ))}
                    </div>
                  </section>
                ))}
              </div>
            )}
          </div>
        ) : (
          <div className="mx-auto grid w-full max-w-4xl gap-5">
            <header className="flex flex-wrap items-start justify-between gap-3 border-b border-border pb-4">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h1 className="text-xl font-semibold tracking-tight text-foreground">
                    {t(m.pluginsSkills)}
                  </h1>
                  <Badge tone="neutral">{t(m.pluginsComingSoon)}</Badge>
                </div>
                <p className="mt-1 text-sm text-muted-foreground">{t(m.pluginsSkillsSubtitle)}</p>
              </div>
              <Link
                href={consolePaths.integrations(workspaceId)}
                className="inline-flex h-9 items-center gap-1.5 rounded-full border border-border bg-card px-3.5 text-sm font-medium text-foreground transition-colors hover:bg-muted/60"
              >
                <span>{t(m.mcpTitle)}</span>
                <Icon icon={ArrowUpRight01Icon} size={14} aria-hidden />
              </Link>
            </header>

            {skillsQuery.isPending ? (
              <p role="status" className="py-6 text-sm text-muted-foreground">
                {t(m.mobileLoading)}
              </p>
            ) : skillsQuery.isError ? (
              <Notice retry={() => void skillsQuery.refetch()} retryLabel={t(m.botSettingsRefresh)}>
                {actionErrorMessage(skillsQuery.error, locale)}
              </Notice>
            ) : workspaceSkills.length === 0 ? (
              <div className="rounded-panel border border-dashed border-border bg-card/60 px-6 py-12 text-center">
                <p className="text-sm text-muted-foreground">{t(m.pluginsSkillsEmpty)}</p>
              </div>
            ) : (
              <ul
                role="list"
                className="divide-y divide-border rounded-panel border border-border bg-card"
              >
                {workspaceSkills.map((skill) => (
                  <li key={skill.id} className="grid gap-1 px-4 py-3">
                    <p className="text-sm font-medium text-foreground">{skill.name}</p>
                    <p className="line-clamp-2 text-xs text-muted-foreground">
                      {skill.instructions}
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
