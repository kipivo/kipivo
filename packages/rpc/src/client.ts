import type { ApiClient } from "@kipivo/contract/api";
import { createORPCClient, ORPCError, type ClientContext } from "@orpc/client";
import { RPCLink, type RPCLinkOptions } from "@orpc/client/fetch";
import { rpcPrefix } from "./paths.js";

type RpcClientOptions = Pick<RPCLinkOptions<ClientContext>, "origin" | "headers" | "fetch">;

export function createRpcClient(options: RpcClientOptions = {}): ApiClient {
  return createORPCClient(new RPCLink({ ...options, url: rpcPrefix }));
}

export function isSessionRevocationError(error: unknown) {
  return error instanceof ORPCError && error.code === "SESSION_REVOCATION_FAILED";
}
