import { builtInSnippets, useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { keys } from "@kipivo/client/react";
import { useQuery } from "@tanstack/react-query";
import { StyleSheet, View } from "react-native";
import { useSession } from "./session";
import { GroupedCard, GroupedRow } from "./ui";

export function SnippetChoices({
  value,
  choose,
}: {
  value: string;
  choose: (prompt: string) => void;
}) {
  const { locale, t } = useLocale();
  const { client, workspaceId } = useSession();
  const prefix = /^\/([a-z0-9-]*)$/i.exec(value.trim())?.[1]?.toLowerCase();
  const custom = useQuery({
    queryKey: [...keys.workspace(workspaceId), "snippets"],
    queryFn: ({ signal }) => client.rpc.snippets.list({ workspaceId }, { signal }),
    enabled: prefix !== undefined,
  });
  if (prefix === undefined) return null;
  const choices = new Map(builtInSnippets(locale).map((entry) => [entry.slug, entry]));
  for (const entry of custom.data ?? []) choices.set(entry.slug, entry);
  const options = [...choices.values()].filter(({ slug }) => slug.startsWith(prefix)).slice(0, 6);
  if (!options.length) return null;
  return (
    <View style={styles.choices}>
      <GroupedCard title={t(m.snippetsSelect)}>
        {options.map(({ slug, title, template }) => (
          <GroupedRow
            key={slug}
            title={"/" + slug}
            detail={title}
            onPress={() => choose(template)}
          />
        ))}
      </GroupedCard>
    </View>
  );
}

const styles = StyleSheet.create({ choices: { alignSelf: "stretch" } });
