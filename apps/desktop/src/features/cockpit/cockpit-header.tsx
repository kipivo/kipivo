import { useStore } from "zustand";
import { readStoredAccount } from "../../adapters/desktop-session";
import { BotQuickMenu } from "../bot/bot-quick-access";
import { BotPlanInbox } from "../bot/bot-plan-inbox";
import { Button } from "@kipivo/ui/web";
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
  return (
    <header className="flex shrink-0 items-center justify-between gap-3 border-b border-border bg-card px-4 py-2">
      <div className="flex shrink-0 items-center gap-6">
        <strong className="text-base font-semibold tracking-tight">Kipivo</strong>
        <nav className="flex gap-1">
          {connected && (
            <Button
              className="h-8 px-3"
              aria-pressed={showingBots}
              variant={showingBots ? "secondary" : "ghost"}
              onClick={() => {
                if (showingBots) return;
                selectWorkspace();
                setBotsOpen(true);
              }}
            >
              {t("bot.title")}
            </Button>
          )}
          <Button
            className="h-8 px-3"
            aria-pressed={deskOpen}
            variant={deskOpen ? "secondary" : "ghost"}
            onClick={() => setDeskOpen(true)}
          >
            {t("desktop.overview")}
            {connected && activity.data && (attention > 0 || working > 0) && (
              <span
                className="ml-1 text-xs tabular-nums"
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
              className="h-8 px-3"
              aria-pressed={projectsOpen}
              variant={projectsOpen ? "secondary" : "ghost"}
              onClick={() => {
                if (selected) setBotsOpen(false);
                else if (workspaces[0]) selectWorkspace(workspaces[0].id);
                else setPanel("setup");
              }}
            >
              {t("desktop.projects")}
            </Button>
          )}
        </nav>
      </div>
      <div className="flex min-w-0 items-center justify-end gap-2">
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
            className="min-w-20 w-44 rounded-md border border-border bg-background px-2.5 py-1.5 text-xs placeholder:text-muted-foreground focus:ring-1 focus:ring-ring focus:outline-none"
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
        <Button
          variant="ghost"
          className="size-8 p-0"
          title={t("cockpit.settings")}
          aria-label={t("cockpit.settings")}
          aria-haspopup="dialog"
          onClick={() => setPanel("models")}
        >
          <svg
            aria-hidden="true"
            width="18"
            height="18"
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
          className="relative grid size-8 shrink-0 cursor-pointer place-items-center rounded-full bg-foreground text-sm font-semibold text-background hover:opacity-80 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          aria-label={t("desktop.account")}
          title={t("desktop.account")}
          aria-haspopup="dialog"
          onClick={() => setPanel("account")}
        >
          {Array.from(account.user.name.trim() || account.user.email)[0]?.toUpperCase()}
          <span
            title={connected ? t("cockpit.connected") : t("common.offline")}
            className={`absolute right-0 bottom-0 size-2.5 rounded-full border-2 border-card ${connected ? "bg-emerald-500" : "bg-muted-foreground"}`}
          />
        </button>
      </div>
    </header>
  );
}
