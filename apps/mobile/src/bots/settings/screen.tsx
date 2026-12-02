import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { useQuery } from "@tanstack/react-query";
import { Stack, useRouter } from "expo-router";
import { useSession } from "../../session";
import { Heading, LoadError, Pending, Row, Screen, Section } from "../../ui";
import { ComputerSettings } from "./computer";
import { MemorySettings } from "./memory";
import { RuntimeSettings } from "./runtime";
import { RoutineSettings } from "./routines";
import { SkillSettings } from "./skills";
import { TelegramSettings } from "./telegram";

const sections = ["runtime", "routines", "computer", "memory", "skills", "telegram"] as const;
type SettingsSection = (typeof sections)[number];
const sectionCopy = {
  runtime: { label: m.botSettingsRuntime, hint: m.botSettingsRuntimeHint },
  routines: { label: m.botSettingsRoutines, hint: m.botSettingsRoutinesHint },
  computer: { label: m.botSettingsComputer, hint: m.botSettingsComputerHint },
  memory: { label: m.botSettingsMemory, hint: m.botSettingsMemoryHint },
  skills: { label: m.botSettingsSkills, hint: m.botSettingsSkillsHint },
  telegram: { label: m.botSettingsTelegram, hint: m.botSettingsTelegramHint },
} satisfies Record<
  SettingsSection,
  { label: typeof m.botSettingsRuntime; hint: typeof m.botSettingsRuntimeHint }
>;

export function isSettingsSection(input: unknown): input is SettingsSection {
  return sections.some((section) => section === input);
}

export function BotSettings({ botId, section }: { botId: string; section?: SettingsSection }) {
  const { client, workspaceId } = useSession();
  const bot = useQuery(client.queries.bot(workspaceId, botId));
  const router = useRouter();
  const { t } = useLocale();
  const props = { botId, workspaceId, client };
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
          <Heading>{bot.data.name}</Heading>
          {sections.map((item) => (
            <Row
              key={item}
              title={t(sectionCopy[item].label)}
              detail={t(sectionCopy[item].hint)}
              onPress={() =>
                router.push({
                  pathname: "/bots/[botId]/settings/[section]",
                  params: { workspaceId, botId, section: item },
                })
              }
            />
          ))}
        </Section>
      )}
    </Screen>
  );
}
