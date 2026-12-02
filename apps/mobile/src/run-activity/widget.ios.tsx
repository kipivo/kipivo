import { Text, VStack } from "@expo/ui/swift-ui";
import { createLiveActivity } from "expo-widgets";
import type { ActivityContent } from "./controller";

export default createLiveActivity("KipivoRun", (props: ActivityContent) => {
  "widget";
  const timer = <Text date={new Date(props.started)} dateStyle="timer" />;
  return {
    banner: (
      <VStack>
        <Text>{props.status}</Text>
        {timer}
        <Text>{props.synced}</Text>
      </VStack>
    ),
    compactLeading: <Text>{props.status}</Text>,
    compactTrailing: timer,
    minimal: <Text>{props.status}</Text>,
    expandedCenter: <Text>{props.status}</Text>,
    expandedBottom: (
      <VStack>
        {timer}
        <Text>{props.synced}</Text>
      </VStack>
    ),
  };
});
