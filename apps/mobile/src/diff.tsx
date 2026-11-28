import { useMemo, useState } from "react";
import { ScrollView, Text, View } from "react-native";
import { useTheme } from "./theme";
import { Action, Body, Row, Section, useCopy } from "./ui";

const pageSize = 80;
const fileHeader = /(?:^|\n)(?=diff --git )/;

function splitFiles(diff: string) {
  return diff
    .split(fileHeader)
    .filter((chunk) => chunk.trim())
    .map((chunk) => {
      const lines = chunk.split("\n");
      const header =
        lines.find((line) => line.startsWith("+++ ") && line !== "+++ /dev/null") ??
        lines.find((line) => line.startsWith("--- "));
      const name = header?.slice(4).replace(/^[ab]\//, "") ?? lines[0]?.replace(/^diff --git /, "");
      const hunks = lines.filter((line) => line.startsWith("@@")).length;
      return { name, lines, hunks };
    });
}

export function Diff({ content }: { content: string }) {
  const t = useCopy();
  const theme = useTheme();
  const files = useMemo(() => splitFiles(content), [content]);
  const [selected, setSelected] = useState<number>();
  const [page, setPage] = useState(0);
  const file = selected === undefined ? undefined : files[selected];
  if (!files.length) return <Body tone="muted">{t("review.noChanges")}</Body>;
  return (
    <Section title={t("mobile.changedFiles")}>
      {files.map((entry, index) => (
        <Row
          key={index}
          title={entry.name || t("review.diff")}
          detail={`${entry.hunks} ${t("mobile.hunks")}`}
          onPress={() => {
            setSelected(selected === index ? undefined : index);
            setPage(0);
          }}
        />
      ))}
      {file && (
        <View style={{ gap: 8 }}>
          <ScrollView
            horizontal
            accessibilityLabel={t("review.diff")}
            style={{ backgroundColor: theme.panel, borderRadius: 8 }}
          >
            <View style={{ padding: 10 }}>
              {file.lines.slice(page * pageSize, (page + 1) * pageSize).map((line, index) => {
                const color = line.startsWith("@@")
                  ? theme.accent
                  : line.startsWith("+") && !line.startsWith("+++")
                    ? theme.positive
                    : line.startsWith("-") && !line.startsWith("---")
                      ? theme.danger
                      : theme.ink;
                return (
                  <Text
                    key={index}
                    selectable
                    style={{ color, fontFamily: theme.mono, fontSize: 12, lineHeight: 19 }}
                  >
                    {line || " "}
                  </Text>
                );
              })}
            </View>
          </ScrollView>
          {page > 0 && (
            <Action
              kind="secondary"
              label={t("mobile.previous")}
              onPress={() => setPage(page - 1)}
            />
          )}
          {(page + 1) * pageSize < file.lines.length && (
            <Action kind="secondary" label={t("mobile.next")} onPress={() => setPage(page + 1)} />
          )}
        </View>
      )}
    </Section>
  );
}
