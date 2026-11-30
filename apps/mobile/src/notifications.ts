import type { KipivoRpc } from "@kipivo/client";
import { expoPushToken, runPushChannel } from "@kipivo/protocol";
import Constants from "expo-constants";
import * as Device from "expo-device";
import { getLocales } from "expo-localization";
import * as Notifications from "expo-notifications";
import * as SecureStore from "expo-secure-store";
import { useEffect, useRef } from "react";
import { Platform } from "react-native";
import { pushDestination, type PushDestination } from "./push-destination";

const tokenKey = "kipivo.push.token";

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: true,
    shouldSetBadge: false,
  }),
});

export async function enablePush(
  rpc: KipivoRpc,
  locale = getLocales()[0]?.languageCode === "zh" ? ("zh" as const) : ("en" as const),
) {
  const projectId = Constants.easConfig?.projectId ?? Constants.expoConfig?.extra?.eas?.projectId;
  const platform = Platform.OS;
  if (
    !Device.isDevice ||
    typeof projectId !== "string" ||
    (platform !== "ios" && platform !== "android")
  )
    return "unavailable";
  if (platform === "android") {
    await Notifications.setNotificationChannelAsync(runPushChannel, {
      name: "Kipivo",
      importance: Notifications.AndroidImportance.HIGH,
    });
  }
  const existing = await Notifications.getPermissionsAsync();
  const permissions = existing.granted ? existing : await Notifications.requestPermissionsAsync();
  if (!permissions.granted) return "denied";
  const token = expoPushToken.parse(
    (await Notifications.getExpoPushTokenAsync({ projectId })).data,
  );
  const previous = await SecureStore.getItemAsync(tokenKey);
  if (previous && previous !== token) await rpc.pushTokens.unregister({ token: previous });
  await SecureStore.setItemAsync(tokenKey, token);
  await rpc.pushTokens.register({ token, platform, locale });
  return "enabled";
}

export async function hasRegisteredPush() {
  const token = await SecureStore.getItemAsync(tokenKey);
  return Boolean(token) && (await Notifications.getPermissionsAsync()).granted;
}

export async function disablePush(rpc: KipivoRpc) {
  const token = await SecureStore.getItemAsync(tokenKey);
  if (token) await rpc.pushTokens.unregister({ token });
  await clearLocalPushToken();
}

export const clearLocalPushToken = () => SecureStore.deleteItemAsync(tokenKey);

export async function unregisterPush(rpc: KipivoRpc) {
  const token = await SecureStore.getItemAsync(tokenKey);
  try {
    if (token) await rpc.pushTokens.unregister({ token });
  } finally {
    await clearLocalPushToken();
  }
}

export function usePushNavigation(open: (destination: PushDestination) => void) {
  const handled = useRef<string | undefined>(undefined);
  useEffect(() => {
    const onResponse = (response: Notifications.NotificationResponse) => {
      if (response.actionIdentifier !== Notifications.DEFAULT_ACTION_IDENTIFIER) return;
      const { identifier, content } = response.notification.request;
      if (identifier === handled.current) return;
      handled.current = identifier;
      Notifications.clearLastNotificationResponse();
      const destination = pushDestination(content.data);
      if (destination) open(destination);
    };
    const subscription = Notifications.addNotificationResponseReceivedListener(onResponse);
    const last = Notifications.getLastNotificationResponse();
    if (last) onResponse(last);
    return () => subscription.remove();
  }, [open]);
}
