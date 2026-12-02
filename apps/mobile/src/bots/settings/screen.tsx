import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { useProjects } from "@kipivo/client/react";
import { useQuery } from "@tanstack/react-query";
import { Stack, useRouter } from "expo-router";
import type { NativeIconName } from "../../grouped-ui";
import { useSession } from "../../session";
import { GroupedCard, GroupedRow, LoadError, Pending, Screen, Section } from "../../ui";
import { ComputerSettings } from "./computer";
import { GeneralSettings } from "./general";
import { MemorySettings } from "./memory";
import { RuntimeSettings } from "./runtime";
import { RoutineSettings } from "./routines";
import { SkillSettings } from "./skills";
import { TelegramSettings } from "./telegram";

const sections = [
  "general",
  "runtime",
  "routines",
  "computer",
  "memory",
  "skills",
  "telegram",
] as const;
type SettingsSection = (typeof sections)[number];
const sectionCopy = {
  general: { label: m.botEdit, hint: m.botDefaultProject, icon: "edit" },
  runtime: { label: m.botSettingsRuntime, hint: m.botSettingsRuntimeHint, icon: "tune" },
  routines: { label: m.botSettingsRoutines, hint: m.botSettingsRoutinesHint, icon: "schedule" },
  computer: { label: m.botSettingsComputer, hint: m.botSettingsComputerHint, icon: "computer" },
  memory: { label: m.botSettingsMemory, hint: m.botSettingsMemoryHint, icon: "psychology" },
  skills: { label: m.botSettingsSkills, hint: m.botSettingsSkillsHint, icon: "extension" },
  telegram: { label: m.botSettingsTelegram, hint: m.botSettingsTelegramHint, icon: "send" },
} satisfies Record<
  SettingsSection,
  {
    label: typeof m.botSettingsRuntime;
    hint: typeof m.botSettingsRuntimeHint;
    icon: NativeIconName;
  }
>;

export function isSettingsSection(input: unknown): input is SettingsSection {
  return sections.some((section) => section === input);
}

export function BotSettings({ botId, section }: { botId: string; section?: SettingsSection }) {
  const { client, workspaceId } = useSession();
  const bot = useQuery(client.queries.bot(workspaceId, botId));
  const projects = useProjects(client, workspaceId);
  const router = useRouter();
  const { t } = useLocale();
  const props = { botId, workspaceId, client };
  const projectName = projects.data?.find(({ id }) => id === bot.data?.defaultProjectId)?.name;

  return (
    <Screen adjustForKeyboard>
      <Stack.Screen
        options={{
          title: t(section ? sectionCopy[section].label : m.botSettingsTitle),
        }}
      />
      {bot.isPending ? (
        <Pending />
      ) : !bot.data ? (
        <LoadError retry={bot.refetch} />
      ) : bot.data.workspaceId !== workspaceId ? (
        <LoadError />
      ) : section === "general" ? (
        <GeneralSettings key={`${workspaceId}:${botId}`} {...props} bot={bot.data} />
      ) : section === "runtime" ? (
        <RuntimeSettings key={`${workspaceId}:${botId}`} {...props} bot={bot.data} />
      ) : section === "routines" ? (
        <RoutineSettings
          key={`${workspaceId}:${botId}`}
          {...props}
          canEnable={!!bot.data.defaultProjectId}
        />
      ) : section === "computer" ? (
        <ComputerSettings key={`${workspaceId}:${botId}`} {...props} bot={bot.data} />
      ) : section === "memory" ? (
        <MemorySettings key={`${workspaceId}:${botId}`} {...props} />
      ) : section === "skills" ? (
        <SkillSettings key={workspaceId} {...props} />
      ) : section === "telegram" ? (
        <TelegramSettings key={`${workspaceId}:${botId}`} {...props} />
      ) : (
        <Section>
          <GroupedCard>
            <GroupedRow
              icon="smart-toy"
              title={bot.data.name}
              detail={[
                projectName ?? t(m.botNoDefaultProject),
                bot.data.runtimeMode === "cloud_pi"
                  ? t(m.botRuntimeCloud)
                  : bot.data.defaultModel || bot.data.defaultExecutor,
              ].join(" · ")}
              detailLines={2}
              last
            />
          </GroupedCard>
          <GroupedCard title={t(m.botSettingsTitle)}>
            {sections.map((item, index) => (
              <GroupedRow
                key={item}
                icon={sectionCopy[item].icon}
                title={t(sectionCopy[item].label)}
                detail={
                  item === "general"
                    ? [t(m.botName), t(m.botInstructions), t(m.botDefaultProject)].join(" · ")
                    : t(sectionCopy[item].hint)
                }
                detailLines={2}
                last={index === sections.length - 1}
                onPress={() =>
                  router.push({
                    pathname: "/bots/[botId]/settings/[section]",
                    params: { workspaceId, botId, section: item },
                  })
                }
              />
            ))}
          </GroupedCard>
        </Section>
      )}
    </Screen>
  );
}
