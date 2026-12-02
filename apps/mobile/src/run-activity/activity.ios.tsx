import { useRun } from "@kipivo/client/react";
import { useLocale, type Locale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { id, isTerminal } from "@kipivo/protocol";
import Constants from "expo-constants";
import { requireOptionalNativeModule } from "expo";
import * as SecureStore from "expo-secure-store";
import { useEffect, useState, useSyncExternalStore } from "react";
import { AppState } from "react-native";
import { z } from "zod";
import { statusLabels } from "../run-status";
import { Action, Body } from "../ui";
import { createRunActivity, type ActivityRun, type Binding } from "./controller";
import type { MonitorProps, TrackProps } from "./types";

const enabled =
  Constants.expoConfig?.extra?.runActivityPreview === true &&
  !!requireOptionalNativeModule("ExpoWidgets");
const key = "kipivo.live-activity";
const bindingSchema = z.object({
  accountId: z.string(),
  workspaceId: id,
  runId: id,
  activityId: z.string(),
});
const activity = createRunActivity(
  async () => (await import("./widget.ios")).default,
  (value) => {
    SecureStore.setItem(key, JSON.stringify(value));
  },
);

function denied(error: unknown) {
  return (
    error &&
    typeof error === "object" &&
    "code" in error &&
    ["UNAUTHORIZED", "FORBIDDEN", "NOT_FOUND"].includes(String(error.code))
  );
}
function content(run: ActivityRun, locale: Locale, synced: number) {
  const time = new Date(synced).toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" });
  return {
    status: statusLabels[run.status]({}, { locale }),
    synced: `${m.mobileLastSynced({}, { locale })} ${time}`,
    started: Date.parse(run.startedAt ?? run.createdAt),
  };
}
export function useTrackedRun() {
  return useSyncExternalStore(activity.subscribe, activity.snapshot);
}
export async function endRunActivity() {
  if (enabled) await activity.end();
}
export function ActivityMonitor({ client, accountId, workspaces, error }: MonitorProps) {
  const binding = useTrackedRun();
  useEffect(() => {
    if (!enabled) return;
    void activity
      .restore(() => {
        const raw = SecureStore.getItem(key);
        if (!raw) return null;
        try {
          const saved = bindingSchema.safeParse(JSON.parse(raw)).data;
          return saved?.accountId === accountId ? saved : null;
        } catch {
          return null;
        }
      })
      .catch(() => {});
  }, [accountId]);
  const removed =
    !!workspaces && !workspaces.some((workspace) => workspace.id === binding?.workspaceId);
  useEffect(() => {
    if (binding && (removed || denied(error))) void activity.sync(binding, null).catch(() => {});
  }, [binding, removed, error]);
  return enabled && binding?.accountId === accountId && !removed && !denied(error) ? (
    <Tracked key={binding.activityId} client={client} binding={binding} />
  ) : null;
}
function Tracked({ client, binding }: Pick<MonitorProps, "client"> & { binding: Binding }) {
  const { locale } = useLocale();
  const query = useRun(client, binding.workspaceId, binding.runId);
  const { data, dataUpdatedAt, error } = query;
  useEffect(() => {
    if (denied(error) || (data && isTerminal(data.status))) {
      void activity.sync(binding, null).catch(() => {});
    } else if (data && !error && AppState.currentState === "active") {
      void activity.sync(binding, content(data, locale, dataUpdatedAt)).catch(() => {});
    }
  }, [binding, data, dataUpdatedAt, error, locale]);
  return null;
}
export function TrackRun({ accountId, workspaceId, run, syncedAt }: TrackProps) {
  const { locale, t } = useLocale();
  const binding = useTrackedRun();
  const [failed, setFailed] = useState(false);
  const active = binding?.accountId === accountId && binding.runId === run.id;
  if (!enabled || isTerminal(run.status)) return null;
  return (
    <>
      <Action
        kind="secondary"
        disabled={active}
        label={t(active ? m.mobileTrackingRun : m.mobileTrackRun)}
        onPress={() => {
          setFailed(false);
          void activity
            .start(accountId, workspaceId, run, content(run, locale, syncedAt))
            .catch(() => setFailed(true));
        }}
      />
      {failed && <Body tone="danger">{t(m.mobileActivityUnavailable)}</Body>}
    </>
  );
}
