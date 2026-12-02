import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { parseUnifiedDiff, type UnifiedDiffFile } from "@kipivo/protocol";
import { useMemo, useState } from "react";
import { ScrollView, Text, View } from "react-native";
import { useTheme } from "./theme";
import { Action, Body, Row, Section } from "./ui";

const pageSize = 80;

export function Diff({
  content,
  onComment,
}: {
  content: string;
  onComment?: (file: UnifiedDiffFile) => void;
}) {
  const { t } = useLocale();
  const theme = useTheme();
  const files = useMemo(() => parseUnifiedDiff(content), [content]);
  const [selected, setSelected] = useState<number>();
  const [page, setPage] = useState(0);
  const file = selected === undefined ? undefined : files[selected];
  if (!files.length) return <Body tone="muted">{t(m.reviewNoChanges)}</Body>;
  return (
    <Section title={t(m.mobileChangedFiles)}>
      {files.map((entry, index) => (
        <Row
          key={index}
          title={entry.newPath ?? entry.oldPath ?? t(m.reviewDiff)}
          detail={`+${entry.additions} / −${entry.deletions} · ${entry.hunks.length} ${t(m.mobileHunks)}`}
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
            accessibilityLabel={t(m.reviewDiff)}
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
              label={t(m.reviewAddComment)}
              onPress={() => onComment(file)}
            />
          )}
          {page > 0 && (
            <Action
              kind="secondary"
              label={t(m.mobilePrevious)}
              onPress={() => setPage(page - 1)}
            />
          )}
          {(page + 1) * pageSize < file.lines.length && (
            <Action kind="secondary" label={t(m.mobileNext)} onPress={() => setPage(page + 1)} />
          )}
        </View>
      )}
    </Section>
  );
}
