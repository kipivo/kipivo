import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { Button, PopoverTrigger } from "@kipivo/ui";
import {
  ArrowRight01Icon,
  BotIcon,
  Folder01Icon,
  Icon,
  Settings02Icon,
  SidebarLeft01Icon,
  SidebarRight01Icon,
} from "@kipivo/ui/icons";
import type { ReactNode, RefObject } from "react";

export const headerIconButton =
  "size-9 px-0 text-muted-foreground hover:text-foreground aria-expanded:bg-accent aria-expanded:text-accent-foreground sm:size-8";

export function BotListToggle() {
  const { t } = useLocale();
  const label = t(m.botListToggle);
  return (
    <PopoverTrigger
      render={
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className={`${headerIconButton} lg:hidden`}
          aria-label={label}
          title={label}
        >
          <Icon icon={SidebarLeft01Icon} size={18} aria-hidden />
        </Button>
      }
    />
  );
}

export function BotConversationHeader({
  name,
  project,
  titleId,
  settingsId,
  settingsOpen,
  settingsTrigger,
  onSettings,
  contextId,
  contextOpen,
  contextTrigger,
  hasContextSheet,
  onContext,
  actions,
}: {
  name: string;
  project?: string;
  titleId: string;
  settingsId: string;
  settingsOpen: boolean;
  settingsTrigger: RefObject<HTMLButtonElement | null>;
  onSettings: () => void;
  contextId: string;
  contextOpen: boolean;
  contextTrigger: RefObject<HTMLButtonElement | null>;
  hasContextSheet: boolean;
  onContext: () => void;
  actions?: ReactNode;
}) {
  const { t } = useLocale();
  const settings = t(m.botSettingsTitle);
  const context = t(m.botContext);
  return (
    <header className="flex h-13 shrink-0 items-center gap-1 border-b border-border px-3 sm:px-5">
      <div className="flex min-w-0 flex-1 items-center gap-1.5 sm:gap-2">
        {project ? (
          <>
            <Icon
              icon={Folder01Icon}
              size={16}
              aria-hidden
              className="shrink-0 text-muted-foreground"
            />
            <span
              className="max-w-[43%] truncate text-xs text-muted-foreground sm:text-sm"
              title={project}
            >
              {project}
            </span>
            <Icon
              icon={ArrowRight01Icon}
              size={14}
              aria-hidden
              className="shrink-0 text-muted-foreground"
            />
          </>
        ) : (
          <Icon icon={BotIcon} size={17} aria-hidden className="shrink-0 text-muted-foreground" />
        )}
        <h1 id={titleId} className="truncate text-sm font-semibold" title={name}>
          {name}
        </h1>
      </div>
      <BotListToggle />
      <Button
        ref={contextTrigger}
        size="sm"
        variant="ghost"
        className={headerIconButton}
        aria-label={context}
        title={context}
        aria-expanded={contextOpen}
        aria-controls={contextOpen ? contextId : undefined}
        aria-haspopup={hasContextSheet ? "dialog" : undefined}
        onClick={onContext}
      >
        <Icon icon={SidebarRight01Icon} size={18} aria-hidden />
      </Button>
      <Button
        ref={settingsTrigger}
        size="sm"
        variant="ghost"
        className={headerIconButton}
        aria-label={settings}
        title={settings}
        aria-expanded={settingsOpen}
        aria-controls={settingsId}
        onClick={onSettings}
      >
        <Icon icon={Settings02Icon} size={17} aria-hidden />
      </Button>
      {actions}
    </header>
  );
}
