import { coreContract } from "@kipivo/contract/core";
import { implement } from "@orpc/server";
export function createRpcContract() {
  return implement(coreContract);
}
export type RpcContract = ReturnType<typeof createRpcContract>;
export type RpcRuntime = {
  stateDir: string;
  hostId: string;
  version: string;
  fetchImpl?: typeof fetch;
  stop: (reason: string) => Promise<void>;
};
export type CheckPath = (candidate: string, allowOwn?: boolean) => void;
