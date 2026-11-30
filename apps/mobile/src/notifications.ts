import type { KipivoRpc } from "@kipivo/client";
import {
  approvalActionCategory,
  approvalPushChannel,
  approvalPushData,
  expoPushToken,
  runPushChannel,
} from "@kipivo/protocol";
import Constants from "expo-constants";
import * as Device from "expo-device";
import { fetch as expoFetch } from "expo/fetch";
import { getLocales } from "expo-localization";
import * as Notifications from "expo-notifications";
import * as TaskManager from "expo-task-manager";
import { createTransport } from "@kipivo/client";
import { apiUrl, getSessionBearer } from "./auth";
import { translate } from "@kipivo/i18n/copy";
import * as SecureStore from "expo-secure-store";
import { useEffect, useRef } from "react";
import { Platform } from "react-native";
import { pushDestination, type PushDestination } from "./push-destination";

const actionTask = "kipivo-approval-notification";
if (Platform.OS === "android") {
  TaskManager.defineTask<Notifications.NotificationTaskPayload>(
    actionTask,
    async ({ data, error }) => {
      if (error || !data || !("actionIdentifier" in data) || !apiUrl) return;
      const { actionIdentifier, notification } = data;
      const decision =
        actionIdentifier === "kipivo-approve"
          ? "approve"
          : actionIdentifier === "kipivo-reject"
            ? "reject"
            : undefined;
      if (!decision || notification.request.content.categoryIdentifier !== approvalActionCategory)
        return;
      const parsed = approvalPushData.safeParse(notification.request.content.data);
      if (!parsed.success) return;
      try {
        const token = await getSessionBearer();
        if (!token) return;
        const { rpc } = createTransport({
          baseUrl: apiUrl,
          fetch: (input, init) =>
            expoFetch(input, { ...init, credentials: "omit", redirect: "error" }),
          auth: { kind: "bearer", getToken: () => token },
        });
        await rpc.approvals.quickDecide({ approvalId: parsed.data.approvalId, decision });
      } catch {
        // Authentication or the decision lease can expire before an action arrives.
      }
    },
  );
}

const tokenKey = "kipivo.push.token";

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: true,
    shouldSetBadge: false,
  }),
});

async function configureApprovalActions(locale: "zh" | "en") {
  const platform = Platform.OS;
  if (platform !== "android" && platform !== "ios") return;
  const options = { opensAppToForeground: false, isAuthenticationRequired: true };
  await Notifications.setNotificationCategoryAsync(approvalActionCategory, [
    {
      identifier: "kipivo-approve",
      buttonTitle: translate(locale, "approval.quickAllow"),
      options,
    },
    { identifier: "kipivo-reject", buttonTitle: translate(locale, "approval.reject"), options },
  ]);
  if (platform === "android") {
    await Notifications.registerTaskAsync(actionTask);
    await Notifications.setNotificationChannelAsync(approvalPushChannel, {
      name: translate(locale, "activity.pendingApprovals"),
      importance: Notifications.AndroidImportance.HIGH,
    });
    await Notifications.setNotificationChannelAsync(runPushChannel, {
      name: "Kipivo",
      importance: Notifications.AndroidImportance.HIGH,
    });
  }
}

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
  await configureApprovalActions(locale);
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
    void hasRegisteredPush()
      .then((enabled) => {
        if (enabled)
          return configureApprovalActions(getLocales()[0]?.languageCode === "zh" ? "zh" : "en");
      })
      .catch(() => undefined);
  }, []);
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
