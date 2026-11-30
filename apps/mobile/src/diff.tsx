import { parseUnifiedDiff, type UnifiedDiffFile } from "@kipivo/protocol";
import { useMemo, useState } from "react";
import { ScrollView, Text, View } from "react-native";
import { useTheme } from "./theme";
import { Action, Body, Row, Section, useCopy } from "./ui";

const pageSize = 80;

export function Diff({
  content,
  onComment,
}: {
  content: string;
  onComment?: (file: UnifiedDiffFile) => void;
}) {
  const t = useCopy();
  const theme = useTheme();
  const files = useMemo(() => parseUnifiedDiff(content), [content]);
  const [selected, setSelected] = useState<number>();
  const [page, setPage] = useState(0);
  const file = selected === undefined ? undefined : files[selected];
  if (!files.length) return <Body tone="muted">{t("review.noChanges")}</Body>;
  return (
    <Section title={t("mobile.changedFiles")}>
      {files.map((entry, index) => (
        <Row
          key={index}
          title={entry.newPath ?? entry.oldPath ?? t("review.diff")}
          detail={`+${entry.additions} / −${entry.deletions} · ${entry.hunks.length} ${t("mobile.hunks")}`}
          expanded={selected === index}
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
                const color =
                  line.kind === "hunk"
                    ? theme.accent
                    : line.kind === "addition"
                      ? theme.positive
                      : line.kind === "deletion"
                        ? theme.danger
                        : theme.ink;
                return (
                  <Text
                    key={index}
                    selectable
                    style={{ color, fontFamily: theme.mono, fontSize: 12, lineHeight: 19 }}
                  >
                    {onComment && (line.oldLine !== undefined || line.newLine !== undefined)
                      ? `${String(line.oldLine ?? " ").padStart(4)} ${String(line.newLine ?? " ").padStart(4)}  `
                      : ""}
                    {line.text || " "}
                  </Text>
                );
              })}
            </View>
          </ScrollView>
          {onComment && (file.oldPath || file.newPath) && (
            <Action
              kind="secondary"
              label={t("review.addComment")}
              onPress={() => onComment(file)}
            />
          )}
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
