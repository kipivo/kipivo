import type { Conversation } from "@kipivo/client/agent";
import { usePreferences, useTranslations } from "@kipivo/i18n/desktop";
import { Preferences } from "@kipivo/ui";
import { PenSquare, Settings2 } from "lucide-react";
import { lazy, Suspense, type ReactNode } from "react";
import type { AgentKind, ChatModel } from "../../lib/agent.js";
import { isDesktop } from "../../lib/runtime.js";

const ContextPanel = lazy(() => import("./context-panel.js"));

interface ChatHeaderProps {
  toggle: ReactNode;
  tools: ReactNode;
  trailing: ReactNode;
  terminalToggle?: ReactNode;
  account: ReactNode;
  projectLabel?: string;
  kind: AgentKind;
  model: ChatModel;
  usage: Conversation["usage"];
  busy: boolean;
  blocked: boolean;
  newChatDisabled: boolean;
  onNewChat: () => void;
  onCompact: () => Promise<void>;
  onOpenSettings: () => void;
}

export function ChatHeader({
  toggle,
  tools,
  trailing,
  terminalToggle,
  account,
  projectLabel,
  kind,
  model,
  usage,
  busy,
  blocked,
  newChatDisabled,
  onNewChat,
  onCompact,
  onOpenSettings,
}: ChatHeaderProps) {
  const t = useTranslations("app");
  const preferences = usePreferences();

  return (
    <header
      className={
        isDesktop
          ? "studio-header"
          : "flex flex-wrap items-center justify-between pt-4.5 pr-6 pb-2.5 pl-4 max-sm:px-2 narrow:px-1 short:pt-2.5 short:pb-0 max-sm:[&_.tool]:px-1.5 narrow:[&_button.tool]:px-1.25"
      }
    >
      <div className="flex items-center gap-1">
        {toggle}
        <button
          className="tool"
          title={t("startChat")}
          disabled={newChatDisabled}
          onClick={onNewChat}
        >
          <PenSquare /> <span className="studio-new max-[540px]:sr-only">{t("newChat")}</span>
        </button>
      </div>
      {isDesktop && projectLabel && (
        <span className="studio-project ml-2 min-w-0 truncate text-[13px] font-medium">
          {projectLabel}
        </span>
      )}
      <div className="ml-auto flex items-center gap-2 max-sm:gap-1">
        {tools}
        {kind === "kipivo" && usage && (
          <Suspense fallback={null}>
            <ContextPanel
              model={model}
              usage={usage}
              disabled={blocked || busy}
              compact={onCompact}
            />
          </Suspense>
        )}
        {isDesktop && (
          <button
            type="button"
            className="tool"
            aria-haspopup="dialog"
            title={t("providers.title")}
            aria-label={t("providers.title")}
            disabled={busy || blocked}
            onClick={onOpenSettings}
          >
            <Settings2 />
          </button>
        )}
      </div>
      <div className="flex items-center gap-2 max-sm:gap-1 sm:min-w-0 sm:pl-2 max-sm:pl-1 narrow:pl-0">
        {terminalToggle}
        {!isDesktop && <Preferences {...preferences} />}
        {trailing}
        {account}
      </div>
    </header>
  );
}
