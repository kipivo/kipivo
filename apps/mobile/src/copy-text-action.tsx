import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import * as Clipboard from "expo-clipboard";
import { useState } from "react";
import { Alert } from "react-native";
import { Action } from "./ui";

export function CopyTextAction({ label, text }: { label: string; text: string }) {
  const { t } = useLocale();
  const [copied, setCopied] = useState<string>();
  return (
    <Action
      label={copied === text ? t(m.reviewCopied) : label}
      kind="secondary"
      onPress={() =>
        void Clipboard.setStringAsync(text)
          .then((success) => {
            if (success) setCopied(text);
            else Alert.alert(t(m.reviewCopyFailed));
          })
          .catch(() => Alert.alert(t(m.reviewCopyFailed)))
      }
    />
  );
}
