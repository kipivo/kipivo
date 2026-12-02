import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import {
  useKipivoClient,
  useRealtime,
  useWorkspaces,
  type KipivoClient,
} from "@kipivo/client/react";
import { id, workspace, type RpcOutput } from "@kipivo/protocol";
import {
  useGlobalSearchParams,
  useLocalSearchParams,
  useRootNavigationState,
  useRouter,
} from "expo-router";
import { fetch as expoFetch } from "expo/fetch";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { onlineManager } from "@tanstack/react-query";
import { z } from "zod";
import { useNetworkState } from "expo-network";
import { readSessionCache, writeSessionCache } from "./offline-files";
import { AppState } from "react-native";
import { apiUrl, getSessionBearer, type MobileAccount } from "./auth";
import { usePushNavigation } from "./notifications";
import { ActivityMonitor, useTrackedRun } from "./run-activity/activity";
import { Body, LoadError, Pending, Screen } from "./ui";

const options = {
  baseUrl: apiUrl ?? "http://127.0.0.1:3001",
  fetch: expoFetch,
  auth: { kind: "bearer" as const, getToken: getSessionBearer },
};
type SessionData = {
  client: KipivoClient;
  account: MobileAccount;
  workspaceId: string;
  workspaces: RpcOutput["workspaces"]["list"];
  selectWorkspace: (id: string) => void;
};
const SessionContext = createContext<SessionData | null>(null);

function workspaceForRoute(session: SessionData, workspaceParam: unknown) {
  return session.workspaces.find(({ id }) => id === workspaceParam)?.id ?? session.workspaceId;
}

function useSessionData() {
  const session = useContext(SessionContext);
  if (!session) throw new Error("Missing active workspace");
  return session;
}

function onForeground(refresh: () => void) {
  const subscription = AppState.addEventListener("change", (state) => {
    if (state === "active") refresh();
  });
  return () => subscription.remove();
}

export function Session({ account, children }: { account: MobileAccount; children: ReactNode }) {
  const client = useKipivoClient(options);
  const workspaces = useWorkspaces(client);
  return (
    <>
      <ActivityMonitor
        client={client}
        accountId={account.id}
        workspaces={workspaces.data}
        error={workspaces.error}
      />
      <WorkspaceSession account={account} client={client} workspaces={workspaces}>
        {children}
      </WorkspaceSession>
    </>
  );
}

function WorkspaceSession({
  account,
  children,
  client,
  workspaces,
}: {
  account: MobileAccount;
  children: ReactNode;
  client: KipivoClient;
  workspaces: ReturnType<typeof useWorkspaces>;
}) {
  const { t } = useLocale();
  const network = useNetworkState();
  const offline = network.isConnected === false || network.isInternetReachable === false;
  const stored = useMemo(
    () => z.array(workspace).safeParse(readSessionCache(account.id)).data,
    [account.id],
  );
  const available = workspaces.data ?? (offline || workspaces.isPending ? stored : undefined);
  useEffect(() => {
    onlineManager.setOnline(!offline);
  }, [offline]);
  useEffect(() => {
    if (workspaces.data) writeSessionCache(account.id, workspaces.data);
  }, [account.id, workspaces.data]);
  const [selected, selectWorkspace] = useState<string>();
  const workspaceId = available?.find(({ id }) => id === selected)?.id ?? available?.[0]?.id;
  if (!available && workspaces.isPending && !offline)
    return (
      <Screen>
        <Pending />
      </Screen>
    );
  if (!available && (workspaces.isError || offline))
    return (
      <Screen>
        <LoadError retry={workspaces.refetch} />
      </Screen>
    );
  if (!workspaceId || !available)
    return (
      <Screen>
        <Body>{t(m.mobileNoWorkspace)}</Body>
      </Screen>
    );
  return (
    <SessionContext.Provider
      value={{ client, account, workspaceId, workspaces: available, selectWorkspace }}
    >
      <Realtime />
      {children}
    </SessionContext.Provider>
  );
}

function Realtime() {
  const session = useSessionData();
  const { client, workspaces } = session;
  const { runId, workspaceId: workspaceParam } = useGlobalSearchParams();
  const workspaceId = workspaceForRoute(session, workspaceParam);
  const parsed = id.safeParse(runId);
  const router = useRouter();
  const open = useCallback<Parameters<typeof usePushNavigation>[0]>(
    (destination) => {
      if (
        "workspaceId" in destination.params &&
        destination.params.workspaceId &&
        !workspaces.some(({ id }) => id === destination.params.workspaceId)
      )
        return;
      router.navigate(destination);
    },
    [router, workspaces],
  );
  const tracked = useTrackedRun();
  const active =
    tracked?.accountId === session.account.id &&
    workspaces.some((item) => item.id === tracked.workspaceId)
      ? tracked
      : null;
  const runIds = parsed.success ? [parsed.data] : [];
  if (active?.workspaceId === workspaceId) runIds.push(active.runId);
  useRealtime(client, { workspaceId, runIds, onForeground });
  const ready = useRootNavigationState()?.key;
  return (
    <>
      {active && active.workspaceId !== workspaceId && (
        <TrackedWorkspace client={client} workspaceId={active.workspaceId} runId={active.runId} />
      )}
      {ready && <PushNavigation open={open} />}
    </>
  );
}

function TrackedWorkspace({
  client,
  workspaceId,
  runId,
}: {
  client: KipivoClient;
  workspaceId: string;
  runId: string;
}) {
  useRealtime(client, { workspaceId, runIds: [runId], onForeground });
  return null;
}

function PushNavigation({ open }: { open: Parameters<typeof usePushNavigation>[0] }) {
  const { client } = useSessionData();
  usePushNavigation(open, client.rpc);
  return null;
}

export function useSession() {
  const session = useSessionData();
  const { workspaceId } = useLocalSearchParams();
  return {
    ...session,
    workspaceId: workspaceForRoute(session, workspaceId),
  };
}
