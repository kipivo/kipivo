import { Button, Host } from "@expo/ui/swift-ui";
import { buttonStyle, controlSize, disabled, tint } from "@expo/ui/swift-ui/modifiers";
import { requireOptionalNativeModule } from "expo";
import { useTheme } from "./theme";
import { Action, type ActionProps } from "./ui";

export function NativeApprove(props: ActionProps) {
  const theme = useTheme();
  if (!requireOptionalNativeModule("ExpoUI")) return <Action {...props} />;
  return (
    <Host matchContents={{ vertical: true }} style={{ minHeight: 44 }} alignment="leading">
      <Button
        label={props.label}
        onPress={props.onPress}
        modifiers={[
          buttonStyle("borderedProminent"),
          controlSize("large"),
          tint(theme.accent),
          disabled(props.disabled ?? false),
        ]}
      />
    </Host>
  );
}
