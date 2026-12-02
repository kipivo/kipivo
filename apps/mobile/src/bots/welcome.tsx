import MaterialIcons from "@expo/vector-icons/MaterialIcons";
import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import type { RpcOutput } from "@kipivo/protocol";
import type { ComponentProps } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useTheme } from "../theme";

type IconName = ComponentProps<typeof MaterialIcons>["name"];

type WelcomeBot = Pick<RpcOutput["bots"]["get"], "name" | "rolePrompt" | "defaultProjectId">;

type StarterSpec = {
  id: string;
  icon: IconName;
  title: typeof m.botStarterExploreTitle;
  prompt: typeof m.botStarterExplorePrompt;
};

const projectStarters: readonly StarterSpec[] = [
  {
    id: "explore",
    icon: "search",
    title: m.botStarterExploreTitle,
    prompt: m.botStarterExplorePrompt,
  },
  {
    id: "fix",
    icon: "build",
    title: m.botStarterFixTitle,
    prompt: m.botStarterFixPrompt,
  },
  {
    id: "review",
    icon: "account-tree",
    title: m.botStarterReviewTitle,
    prompt: m.botStarterReviewPrompt,
  },
  {
    id: "plan",
    icon: "dashboard",
    title: m.botStarterPlanTitle,
    prompt: m.botStarterPlanPrompt,
  },
];

const generalStarters: readonly StarterSpec[] = [
  {
    id: "breakdown",
    icon: "checklist",
    title: m.botStarterBreakDownTitle,
    prompt: m.botStarterBreakDownPrompt,
  },
  {
    id: "draft",
    icon: "edit",
    title: m.botStarterDraftTitle,
    prompt: m.botStarterDraftPrompt,
  },
  {
    id: "summarize",
    icon: "description",
    title: m.botStarterSummarizeTitle,
    prompt: m.botStarterSummarizePrompt,
  },
];

export function BotWelcome({
  bot,
  projectName,
  onPickPrompt,
}: {
  bot: WelcomeBot;
  projectName?: string;
  onPickPrompt: (prompt: string) => void;
}) {
  const { t } = useLocale();
  const theme = useTheme();
  const starters = bot.defaultProjectId ? projectStarters : generalStarters;
  const hint = projectName
    ? t(m.botWelcomeProjectHint, { project: projectName })
    : t(m.botWelcomeGeneralHint);

  return (
    <View accessibilityLabel={t(m.botEmptyMessages)} style={styles.root}>
      <View style={styles.hero}>
        <View style={[styles.badge, { backgroundColor: theme.panel, borderColor: theme.line }]}>
          <MaterialIcons name="smart-toy" size={22} color={theme.ink} accessible={false} />
        </View>
        <Text style={[styles.title, { color: theme.ink }]}>
          {t(m.botWelcomeTitle, { name: bot.name })}
        </Text>
        <Text numberOfLines={3} style={[styles.subtitle, { color: theme.muted }]}>
          {bot.rolePrompt?.trim() || hint}
        </Text>
      </View>

      <View style={styles.startersSection}>
        <Text style={[styles.sectionLabel, { color: theme.muted }]}>{t(m.botWelcomeStarters)}</Text>
        <View style={styles.list}>
          {starters.map((starter) => {
            const promptText = t(starter.prompt);
            const titleText = t(starter.title);
            return (
              <Pressable
                key={starter.id}
                accessibilityRole="button"
                accessibilityLabel={titleText}
                accessibilityHint={promptText}
                onPress={() => onPickPrompt(promptText)}
                style={({ pressed }) => [
                  styles.card,
                  {
                    backgroundColor: theme.panel,
                    borderColor: theme.line,
                    opacity: pressed ? 0.72 : 1,
                  },
                ]}
              >
                <View style={[styles.iconWrap, { backgroundColor: theme.sunken }]}>
                  <MaterialIcons
                    name={starter.icon}
                    size={17}
                    color={theme.muted}
                    accessible={false}
                  />
                </View>
                <View style={styles.cardBody}>
                  <Text numberOfLines={1} style={[styles.cardTitle, { color: theme.ink }]}>
                    {titleText}
                  </Text>
                  <Text numberOfLines={2} style={[styles.cardPrompt, { color: theme.muted }]}>
                    {promptText}
                  </Text>
                </View>
                <MaterialIcons
                  name="chevron-right"
                  size={18}
                  color={theme.muted}
                  accessible={false}
                />
              </Pressable>
            );
          })}
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    paddingTop: 28,
    paddingBottom: 16,
    gap: 24,
  },
  hero: {
    alignItems: "center",
    paddingHorizontal: 12,
    gap: 8,
  },
  badge: {
    width: 46,
    height: 46,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 2,
  },
  title: {
    fontSize: 19,
    fontWeight: "600",
    textAlign: "center",
  },
  subtitle: {
    fontSize: 14,
    lineHeight: 20,
    textAlign: "center",
    maxWidth: 320,
  },
  startersSection: {
    gap: 10,
  },
  sectionLabel: {
    fontSize: 12,
    fontWeight: "600",
    paddingHorizontal: 2,
  },
  list: {
    gap: 8,
  },
  card: {
    minHeight: 60,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
  },
  iconWrap: {
    width: 34,
    height: 34,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
  },
  cardBody: {
    flex: 1,
    gap: 2,
  },
  cardTitle: {
    fontSize: 14,
    fontWeight: "600",
  },
  cardPrompt: {
    fontSize: 12,
    lineHeight: 17,
  },
});
