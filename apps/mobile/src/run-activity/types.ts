import type { KipivoClient } from "@kipivo/client/react";
import type { RpcOutput } from "@kipivo/protocol";
import type { ActivityRun } from "./controller";

export type MonitorProps = {
  client: KipivoClient;
  accountId: string;
  workspaces?: RpcOutput["workspaces"]["list"];
  error: unknown;
};
export type TrackProps = {
  accountId: string;
  workspaceId: string;
  run: ActivityRun;
  syncedAt: number;
};
