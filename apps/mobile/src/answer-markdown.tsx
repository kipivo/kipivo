import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { fromMarkdown } from "mdast-util-from-markdown";
import { memo, useMemo } from "react";
import { Linking, ScrollView, StyleSheet, Text, View } from "react-native";
import { CopyTextAction } from "./copy-text-action";
import { useTheme } from "./theme";
import { Body, Heading } from "./ui";

type Block = ReturnType<typeof fromMarkdown>["children"][number];
type Inline = Extract<Block, { type: "paragraph" }>["children"][number];

function safeHref(value: string) {
  if (!/^(?:https?:\/\/|mailto:)/i.test(value)) return undefined;
  try {
    return new URL(value).href;
  } catch {
    return undefined;
  }
}

function InlineText({ node }: { node: Inline }) {
  const theme = useTheme();
  switch (node.type) {
    case "text":
    case "html":
      return node.value;
    case "break":
      return "\n";
    case "inlineCode":
      return <Text style={{ fontFamily: theme.mono }}>{node.value}</Text>;
    case "image":
    case "imageReference":
      return node.alt;
    case "strong":
      return (
        <Text style={{ fontWeight: "700" }}>
          <InlineContent nodes={node.children} />
        </Text>
      );
    case "emphasis":
      return (
        <Text style={{ fontStyle: "italic" }}>
          <InlineContent nodes={node.children} />
        </Text>
      );
    case "link": {
      const href = safeHref(node.url);
      return href ? (
        <Text
          accessibilityRole="link"
          style={{ color: theme.accent, textDecorationLine: "underline" }}
          onPress={() => void Linking.openURL(href).catch(() => undefined)}
        >
          <InlineContent nodes={node.children} />
        </Text>
      ) : (
        <InlineContent nodes={node.children} />
      );
    }
    case "linkReference":
      return <InlineContent nodes={node.children} />;
    default:
      return null;
  }
}

function InlineContent({ nodes }: { nodes: readonly Inline[] }) {
  return nodes.map((node, index) => (
    <InlineText key={node.position?.start.offset ?? index} node={node} />
  ));
}

function CodeBlock({ code, language }: { code: string; language?: string | null }) {
  const { t } = useLocale();
  const theme = useTheme();
  return (
    <View style={[styles.code, { borderColor: theme.line, backgroundColor: theme.sunken }]}>
      <View style={styles.codeHeader}>
        <Text style={{ color: theme.muted, fontFamily: theme.mono }}>
          {language || t(m.markdownCode)}
        </Text>
        <CopyTextAction label={t(m.copyCode)} text={code} />
      </View>
      <ScrollView horizontal nestedScrollEnabled>
        <Text selectable style={{ color: theme.ink, fontFamily: theme.mono }}>
          {code}
        </Text>
      </ScrollView>
    </View>
  );
}

function MarkdownBlock({ node }: { node: Block }) {
  const theme = useTheme();
  switch (node.type) {
    case "heading":
      return (
        <Heading>
          <InlineContent nodes={node.children} />
        </Heading>
      );
    case "paragraph":
      return (
        <Text selectable style={{ color: theme.ink, fontSize: 15, lineHeight: 22 }}>
          <InlineContent nodes={node.children} />
        </Text>
      );
    case "code":
      return <CodeBlock code={node.value} language={node.lang} />;
    case "html":
      return <Body>{node.value}</Body>;
    case "blockquote":
      return (
        <View style={[styles.quote, { borderColor: theme.line }]}>
          <MarkdownBlocks nodes={node.children} />
        </View>
      );
    case "list":
      return (
        <View style={styles.blocks}>
          {node.children.map((item, index) => (
            <View key={item.position?.start.offset ?? index} style={styles.listItem}>
              <Body>{node.ordered ? `${(node.start ?? 1) + index}.` : "•"}</Body>
              <View style={styles.listContent}>
                <MarkdownBlocks nodes={item.children} />
              </View>
            </View>
          ))}
        </View>
      );
    case "thematicBreak":
      return <View style={{ height: StyleSheet.hairlineWidth, backgroundColor: theme.line }} />;
    default:
      return null;
  }
}

function MarkdownBlocks({ nodes }: { nodes: readonly Block[] }) {
  return (
    <View style={styles.blocks}>
      {nodes.map((node, index) => (
        <MarkdownBlock key={node.position?.start.offset ?? index} node={node} />
      ))}
    </View>
  );
}

export const AnswerMarkdown = memo(function AnswerMarkdown({ content }: { content: string }) {
  const document = useMemo(() => fromMarkdown(content), [content]);
  return <MarkdownBlocks nodes={document.children} />;
});

const styles = StyleSheet.create({
  blocks: { gap: 8 },
  code: { gap: 6, padding: 10, borderWidth: StyleSheet.hairlineWidth, borderRadius: 9 },
  codeHeader: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 },
  quote: { borderStartWidth: 2, paddingStart: 10 },
  listItem: { flexDirection: "row", alignItems: "flex-start", gap: 8 },
  listContent: { flex: 1 },
});
