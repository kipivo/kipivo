import * as Clipboard from "expo-clipboard";
import { useState } from "react";
import { Alert } from "react-native";
import { Action, useCopy } from "./ui";

export function CopyTextAction({ label, text }: { label: string; text: string }) {
  const t = useCopy();
  const [copied, setCopied] = useState<string>();
  return (
    <Action
      label={copied === text ? t("review.copied") : label}
      kind="secondary"
      onPress={() =>
        void Clipboard.setStringAsync(text)
          .then((success) => {
            if (success) setCopied(text);
            else Alert.alert(t("review.copyFailed"));
          })
          .catch(() => Alert.alert(t("review.copyFailed")))
      }
    />
  );
}
