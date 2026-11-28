import {
  useKipivoClient,
  useRealtime,
  useWorkspaces,
  type KipivoClient,
} from "@kipivo/client/react";
import { id } from "@kipivo/protocol";
import { useGlobalSearchParams, useRootNavigationState, useRouter } from "expo-router";
import { fetch as expoFetch } from "expo/fetch";
import { createContext, useCallback, useContext, type ReactNode } from "react";
import { AppState } from "react-native";
import { apiUrl, getSessionBearer } from "./auth";
import { usePushNavigation } from "./notifications";
import { Body, LoadError, Pending, Screen, useCopy } from "./ui";

const options = {
  baseUrl: apiUrl ?? "http://127.0.0.1:3001",
  fetch: expoFetch,
  auth: { kind: "bearer" as const, getToken: getSessionBearer },
};
const SessionContext = createContext<{ client: KipivoClient; workspaceId: string } | null>(null);

function onForeground(refresh: () => void) {
  const subscription = AppState.addEventListener("change", (state) => {
    if (state === "active") refresh();
  });
  return () => subscription.remove();
}

export function Session({ children }: { children: ReactNode }) {
  const t = useCopy();
  const client = useKipivoClient(options);
  const workspaces = useWorkspaces(client);
  const workspaceId = workspaces.data?.[0]?.id;
  if (workspaces.isPending)
    return (
      <Screen>
        <Pending />
      </Screen>
    );
  if (workspaces.isError)
    return (
      <Screen>
        <LoadError retry={workspaces.refetch} />
      </Screen>
    );
  if (!workspaceId)
    return (
      <Screen>
        <Body>{t("mobile.noWorkspace")}</Body>
      </Screen>
    );
  return (
    <SessionContext.Provider value={{ client, workspaceId }}>
      <Realtime />
      {children}
    </SessionContext.Provider>
  );
}

function Realtime() {
  const { client, workspaceId } = useSession();
  const { runId } = useGlobalSearchParams();
  const parsed = id.safeParse(runId);
  const router = useRouter();
  const openRun = useCallback(
    ({ run_id, task_id }: { run_id: string; task_id: string }) => {
      router.navigate({ pathname: "/runs/[runId]", params: { runId: run_id, taskId: task_id } });
    },
    [router],
  );
  useRealtime(client, { workspaceId, runIds: parsed.success ? [parsed.data] : [], onForeground });
  return useRootNavigationState()?.key ? <PushNavigation openRun={openRun} /> : null;
}

function PushNavigation({ openRun }: { openRun: Parameters<typeof usePushNavigation>[0] }) {
  usePushNavigation(openRun);
  return null;
}

export function useSession() {
  const session = useContext(SessionContext);
  if (!session) throw new Error("Missing active workspace");
  return session;
}
