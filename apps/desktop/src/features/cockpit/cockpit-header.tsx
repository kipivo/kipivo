import { useStore } from "zustand";
import { readStoredAccount } from "../../adapters/desktop-session";
import { BotQuickMenu } from "../bot/bot-quick-access";
import { BotPlanInbox } from "../bot/bot-plan-inbox";
import { Avatar, BrandMark, Button, ThemeToggle } from "@kipivo/ui/web";
import type { LocalCockpitState } from "./use-local-cockpit";

export function CockpitHeader({
  t,
  deskOpen,
  selectWorkspace,
  setDeskOpen,
  setPanel,
  connected,
  activity,
  showingBots,
  setBotsOpen,
  selected,
  workspaces,
  client,
  account,
  openDestination,
  ui,
  handleSearch,
}: LocalCockpitState["header"]) {
  const searchQuery = useStore(ui.store, (s) => s.searchQuery);
  const projectsOpen = !showingBots && !deskOpen;
  const attention = activity.brief.attention.length + activity.projects.length;
  const working = activity.brief.working.length;
  const openLink: typeof openDestination = (link) => {
    ui.openBot();
    openDestination(link);
  };
  const navBtn = (active: boolean) =>
    active
      ? "h-7 bg-card px-3 text-foreground shadow-xs hover:bg-card"
      : "h-7 px-3 text-muted-foreground hover:text-foreground";

  return (
    <header className="flex h-12 shrink-0 items-center justify-between gap-3 border-b border-sidebar-border bg-sidebar/90 px-4 backdrop-blur-sm">
      <div className="flex shrink-0 items-center gap-4">
        <div className="flex items-center gap-2">
          <BrandMark />
          <strong className="text-sm font-semibold tracking-tight text-foreground">Kipivo</strong>
        </div>
        <nav className="flex items-center gap-0.5 rounded-lg border border-border/70 bg-muted/65 p-0.5">
          {connected && (
            <Button
              size="sm"
              className={navBtn(showingBots)}
              aria-pressed={showingBots}
              variant="ghost"
              onClick={() => {
                if (showingBots) return;
                setDeskOpen(false);
                setBotsOpen(true);
              }}
            >
              {t("bot.title")}
            </Button>
          )}
          <Button
            size="sm"
            className={navBtn(deskOpen)}
            aria-pressed={deskOpen}
            variant="ghost"
            onClick={() => setDeskOpen(true)}
          >
            {t("desktop.overview")}
            {connected && activity.data && (attention > 0 || working > 0) && (
              <span
                className={`ml-1.5 inline-flex min-w-4 items-center justify-center rounded-full px-1 text-[11px] font-semibold tabular-nums ${
                  attention > 0 ? "bg-accent text-accent-foreground" : "bg-info-soft text-info"
                }`}
                role="status"
                title={t("desk.pulse", { active: working, count: attention })}
                aria-label={t("desk.pulse", { active: working, count: attention })}
              >
                {attention || working}
              </span>
            )}
          </Button>
          {connected && (
            <Button
              size="sm"
              className={navBtn(projectsOpen)}
              aria-pressed={projectsOpen}
              variant="ghost"
              onClick={() => {
                setDeskOpen(false);
                if (selected) setBotsOpen(false);
                else if (workspaces[0]) {
                  selectWorkspace(workspaces[0].id);
                  setBotsOpen(false);
                } else setPanel("setup");
              }}
            >
              {t("desktop.projects")}
            </Button>
          )}
        </nav>
      </div>
      <div className="flex min-w-0 items-center justify-end gap-1.5">
        {projectsOpen && (
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => ui.setSearchQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) void handleSearch(searchQuery);
            }}
            aria-label={t("cockpit.search")}
            placeholder={t("cockpit.search")}
            className="min-w-20 w-44 rounded-control border border-input bg-background px-2.5 py-1 text-xs text-foreground placeholder:text-muted-foreground focus:border-ring focus:ring-2 focus:ring-ring/20 focus:outline-none"
          />
        )}
        {connected ? (
          <>
            <BotQuickMenu
              rpc={client.rpc}
              signedIn={() => readStoredAccount()?.user.id === account.user.id}
              onOpen={openLink}
            />
            <BotPlanInbox rpc={client.rpc} expiresAt={account.expiresAt} onOpen={openLink} />
          </>
        ) : (
          <Button variant="ghost" size="sm" onClick={() => setPanel("setup")}>
            {t("cockpit.previewMode")}
          </Button>
        )}
        <ThemeToggle
          label={t("common.theme")}
          labels={{
            light: t("common.themeLight"),
            dark: t("common.themeDark"),
            system: t("common.themeSystem"),
          }}
        />
        <Button
          variant="ghost"
          size="sm"
          className="size-8 p-0 text-muted-foreground hover:text-foreground"
          title={t("cockpit.settings")}
          aria-label={t("cockpit.settings")}
          aria-haspopup="dialog"
          onClick={() => setPanel("models")}
        >
          <svg
            aria-hidden="true"
            width="17"
            height="17"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
          >
            <path d="M3 7h4m4 0h10M3 17h10m4 0h4" />
            <circle cx="9" cy="7" r="2.5" />
            <circle cx="15" cy="17" r="2.5" />
          </svg>
        </Button>
        <button
          type="button"
          className="relative inline-flex shrink-0 cursor-pointer items-center justify-center rounded-full transition-opacity hover:opacity-85 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          aria-label={t("desktop.account")}
          title={t("desktop.account")}
          aria-haspopup="dialog"
          onClick={() => setPanel("account")}
        >
          <span className="sr-only">{t("desktop.account")}</span>
          <Avatar
            aria-hidden="true"
            name={account.user.name.trim() || account.user.email}
            size={32}
            status={connected ? "online" : "away"}
          />
        </button>
      </div>
    </header>
  );
}
