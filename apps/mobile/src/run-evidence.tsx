import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import {
  aiReview,
  maxPreviewAssetBytes,
  previewAssetMime,
  visualPreviewManifest,
} from "@kipivo/protocol";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Image, StyleSheet, View } from "react-native";
import { useSession } from "./session";
import { useTheme } from "./theme";
import { Action, Badge, Body, Section } from "./ui";

const riskTone = { low: "positive", medium: "warning", high: "danger" } as const;
const riskLabels = { low: m.settingsLow, medium: m.settingsMedium, high: m.settingsHigh };
const reviewSections = [
  ["security", m.reviewSecurityFindings],
  ["missingTests", m.reviewMissingTests],
  ["breakingChanges", m.reviewBreakingChanges],
] as const;

export function NativeAiReview({ content }: { content?: string }) {
  const { t } = useLocale();
  const review = aiReview.safeParse(parseJson(content)).data;
  if (!review) return null;
  return (
    <Section title={t(m.reviewAiReview)}>
      <Badge label={t(riskLabels[review.risk])} tone={riskTone[review.risk]} />
      <Body>{review.summary}</Body>
      {reviewSections.map(
        ([field, label]) =>
          !!review[field].length && (
            <View key={field} style={styles.findings}>
              <Body tone="muted">{t(label)}</Body>
              {review[field].map((item, index) => (
                <Body key={index}>{item}</Body>
              ))}
            </View>
          ),
      )}
    </Section>
  );
}

export function NativeVisualPreview({ content }: { content: string }) {
  const { t } = useLocale();
  const [index, setIndex] = useState(0);
  const report = visualPreviewManifest.safeParse(parseJson(content)).data;
  if (!report?.items.length) return null;
  const current = Math.min(index, report.items.length - 1);
  const item = report.items[current]!;
  return (
    <Section title={t(m.reviewVisualPreview)}>
      <Body tone="muted">{item.label}</Body>
      <View style={styles.compare}>
        <PreviewImage fileId={item.beforeFileId} label={t(m.reviewPreviewBefore)} />
        <PreviewImage fileId={item.afterFileId} label={t(m.reviewPreviewAfter)} />
      </View>
      {report.items.length > 1 && (
        <View style={styles.controls}>
          <Action
            kind="secondary"
            label={t(m.mobilePrevious)}
            disabled={current === 0}
            onPress={() => setIndex(current - 1)}
          />
          <Body tone="muted">
            {current + 1} / {report.items.length}
          </Body>
          <Action
            kind="secondary"
            label={t(m.mobileNext)}
            disabled={current >= report.items.length - 1}
            onPress={() => setIndex(current + 1)}
          />
        </View>
      )}
    </Section>
  );
}

function PreviewImage({ fileId, label }: { fileId?: string; label: string }) {
  const { t } = useLocale();
  const theme = useTheme();
  const { client, workspaceId } = useSession();
  const image = useQuery({
    queryKey: ["preview-image", workspaceId, fileId],
    enabled: !!fileId,
    gcTime: 0,
    retry: false,
    queryFn: async ({ signal }) => {
      const file = await client.files.metadata(fileId!, signal);
      if (
        file.kind !== "preview_asset" ||
        !previewAssetMime.safeParse(file.mimeType).success ||
        file.sizeBytes > maxPreviewAssetBytes
      )
        throw new Error("Invalid preview metadata");
      const response = await client.files.download(file.id, signal);
      if (response.headers.get("content-type") !== file.mimeType)
        throw new Error("Invalid preview type");
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (bytes.length !== file.sizeBytes) throw new Error("Invalid preview bytes");
      return `data:${file.mimeType};base64,${encodeBase64(bytes)}`;
    },
  });
  return (
    <View style={styles.preview}>
      <Body tone="muted">{label}</Body>
      <View style={[styles.frame, { backgroundColor: theme.panel }]}>
        {image.data ? (
          <Image
            accessibilityLabel={label}
            source={{ uri: image.data }}
            style={styles.image}
            resizeMode="contain"
          />
        ) : (
          <Body tone="muted">
            {t(fileId && image.isPending ? m.mobileLoading : m.reviewPreviewUnavailable)}
          </Body>
        )}
      </View>
    </View>
  );
}

const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
function encodeBase64(bytes: Uint8Array) {
  let result = "";
  for (let index = 0; index < bytes.length; index += 3) {
    const first = bytes[index]!;
    const second = bytes[index + 1];
    const third = bytes[index + 2];
    result += alphabet[first >> 2];
    result += alphabet[((first & 0b11) << 4) | ((second ?? 0) >> 4)];
    result += second === undefined ? "=" : alphabet[((second & 0b1111) << 2) | ((third ?? 0) >> 6)];
    result += third === undefined ? "=" : alphabet[third & 0b111111];
  }
  return result;
}

function parseJson(content?: string): unknown {
  if (!content) return;
  try {
    return JSON.parse(content);
  } catch {
    return undefined;
  }
}

const styles = StyleSheet.create({
  findings: { gap: 4 },
  compare: { flexDirection: "row", gap: 8 },
  preview: { flex: 1, gap: 6, minWidth: 0 },
  frame: {
    minHeight: 128,
    borderRadius: 6,
    justifyContent: "center",
    alignItems: "center",
    padding: 6,
  },
  image: { width: "100%", height: 164 },
  controls: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    alignItems: "center",
    justifyContent: "space-between",
  },
});
