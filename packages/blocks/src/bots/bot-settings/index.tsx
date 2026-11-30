import * as m from "@kipivo/i18n/messages";
import { Button } from "@kipivo/ui";
import { useId, useState } from "react";
import { useMessages } from "../../shared";
import { BotComputerSettings } from "./computer";
import { BotRuntimeSettings } from "./runtime";
import { BotRoutineSettings } from "./routines";
import { BotMemorySettings } from "./memory";
import { WorkspaceSkillSettings } from "./skills";
import { BotIntegrationSettings } from "./integrations";
import { BotWebhookSettings } from "./webhooks";
import { BotTelegramSettings } from "./telegram";
import type { Bot } from "./shared";

const sections = [
  ["botSettings.routines", BotRoutineSettings],
  ["botSettings.runtime", BotRuntimeSettings],
  ["botSettings.computer", BotComputerSettings],
  ["botSettings.memory", BotMemorySettings],
  ["botSettings.skills", WorkspaceSkillSettings],
  ["mcp.title", BotIntegrationSettings],
  ["botSettings.telegram", BotTelegramSettings],
  ["webhooks", BotWebhookSettings],
] as const;

export function BotSettings({ bot }: { bot: Bot }) {
  const { t, locale } = useMessages();
  const sectionId = useId();
  const [selected, setSelected] = useState(0);
  const [, Section] = sections[selected]!;
  return (
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-5 sm:px-5">
      <div className="sticky top-0 z-10 flex flex-wrap gap-1 border-b border-line bg-panel py-2">
        {sections.map(([title], index) => (
          <Button
            key={title}
            size="sm"
            variant="ghost"
            aria-controls={sectionId}
            aria-pressed={index === selected}
            className="aria-pressed:bg-accent-soft aria-pressed:text-primary"
            onClick={() => setSelected(index)}
          >
            {title === "webhooks" ? m.webhookTitle({}, { locale }) : t(title)}
          </Button>
        ))}
      </div>
      <div id={sectionId} className="@container mx-auto max-w-2xl pt-4">
        <Section bot={bot} />
      </div>
    </div>
  );
}
