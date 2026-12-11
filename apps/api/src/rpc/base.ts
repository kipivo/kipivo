import type { AuthSession } from "@kipivo/auth";
import { apiContract } from "@kipivo/contract/api";
import { ORPCError, implement } from "@orpc/server";
import type { DeviceService } from "../services/device.service.js";

export interface RpcContext {
  session: AuthSession | null;
  deviceService: DeviceService;
  apiVersion: string;
}

export const pub = implement(apiContract).$context<RpcContext>();

export const authed = pub.use(({ context, next }) => {
  if (!context.session) {
    throw new ORPCError("UNAUTHORIZED", {
      message: "Sign in required",
    });
  }

  return next({
    context: {
      session: context.session,
    },
  });
});
