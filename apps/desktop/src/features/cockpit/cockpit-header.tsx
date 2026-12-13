import { readStoredAccount } from "../../adapters/desktop-session";
import { BotQuickMenu } from "../bot/bot-quick-access";
import { BotPlanInbox } from "../bot/bot-plan-inbox";
import { LanguageSelect } from "@kipivo/i18n/desktop";

import { Badge, Button } from "@kipivo/ui/web";
import type { LocalCockpitState } from "./use-local-cockpit";

export function CockpitHeader({
  t,
  deskOpen,
  selectWorkspace,
  setDeskOpen,
  setSettingsOpen,
  connected,
  activity,
  showingBots,
  setBotsOpen,
  selected,
  workspaces,
  setOnboardingDone,
  client,
  account,
  openDestination,
  searchQuery,
  setSearchQuery,
  handleSearch,
  handleSignOut,
}: NonNullable<LocalCockpitState["header"]>) {
  return (
    <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border bg-card px-4 py-2.5">
      <div className="flex items-center gap-3">
        <strong className="text-sm font-semibold">{t("cockpit.title")}</strong>
        <nav className="flex gap-1">
          <Button
            size="sm"
            aria-pressed={deskOpen}
            variant={deskOpen ? "primary" : "ghost"}
            onClick={() => {
              selectWorkspace();
              setDeskOpen(true);
              setSettingsOpen(false);
            }}
          >
            {t("desk.nav")}
            {connected &&
              activity.data &&
              (activity.brief.attention.length + activity.projects.length > 0 ||
                activity.brief.working.length > 0) && (
                <span className="ml-1.5 text-xs tabular-nums" role="status">
                  {t("desk.pulse", {
                    active: activity.brief.working.length,
                    count: activity.brief.attention.length + activity.projects.length,
                  })}
                </span>
              )}
          </Button>
          {connected && (
            <>
              <Button
                size="sm"
                aria-pressed={showingBots}
                variant={showingBots ? "primary" : "ghost"}
                onClick={() => {
                  selectWorkspace();
                  setBotsOpen(true);
                }}
              >
                {t("bot.title")}
              </Button>
              <Button
                size="sm"
                aria-pressed={!showingBots && !deskOpen}
                variant={showingBots || deskOpen ? "ghost" : "primary"}
                onClick={() => {
                  if (!selected) {
                    if (workspaces[0]) selectWorkspace(workspaces[0].id);
                    else setOnboardingDone(false);
                  }
                }}
              >
                {t("bot.workbench")}
              </Button>
            </>
          )}
        </nav>
        <Badge tone={connected ? "success" : "neutral"} dot live={connected}>
          {connected ? t("cockpit.connected") : t("cockpit.previewMode")}
        </Badge>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {connected && (
          <BotQuickMenu
            rpc={client.rpc}
            signedIn={() => readStoredAccount()?.user.id === account.user.id}
            onOpen={(link) => {
              setSettingsOpen(false);
              setBotsOpen(true);
              openDestination(link);
            }}
          />
        )}
        {connected && (
          <BotPlanInbox
            rpc={client.rpc}
            expiresAt={account.expiresAt}
            onOpen={(link) => {
              setBotsOpen(true);
              setSettingsOpen(false);
              openDestination(link);
            }}
          />
        )}
        <LanguageSelect />
        {!showingBots && !deskOpen && (
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void handleSearch();
            }}
            placeholder={t("cockpit.search")}
            className="w-48 rounded-md border border-border bg-background px-2.5 py-1 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-primary"
          />
        )}
        <Button size="sm" variant="ghost" onClick={() => setSettingsOpen(true)}>
          {t("cockpit.settings")}
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setOnboardingDone(false)}>
          {t("cockpit.setup")}
        </Button>
        <Badge tone="neutral">{account.user.name}</Badge>
        <Button size="sm" variant="secondary" onClick={() => void handleSignOut()}>
          {t("common.signOut")}
        </Button>
      </div>
    </header>
  );
}
