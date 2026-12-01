import { ORPCError } from "@orpc/server";
import { z } from "zod";
import type { Tx } from "@kipivo/db/factory";

type BrowserRequest = {
  approvalId: string;
  op: "observe" | "claim" | "renew" | "input" | "release" | "revoke";
  leaseId?: string;
  input?: unknown;
};

export type TakeoverBrowser = (
  computerId: string,
  request: BrowserRequest,
  tx?: Tx,
) => Promise<unknown>;

const reply = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), result: z.unknown() }),
  z.object({ ok: z.literal(false), error: z.object({ code: z.string() }) }),
]);

export async function callTakeoverBroker(
  browser: TakeoverBrowser,
  computerId: string,
  request: BrowserRequest,
  tx?: Tx,
) {
  // Errors from the privileged broker can include page data. Only use known codes,
  // and exclude provider stderr and broker messages from both RPC output and logs.
  let value: unknown;
  try {
    value = await browser(computerId, request, tx);
  } catch (error) {
    if (
      error instanceof ORPCError &&
      (error.code === "CONFLICT" || error.code === "SERVICE_UNAVAILABLE")
    )
      throw new ORPCError(error.code);
    throw new ORPCError("BAD_GATEWAY");
  }
  const response = reply.safeParse(value);
  if (!response.success) throw new ORPCError("BAD_GATEWAY");
  if (response.data.ok) return response.data.result;
  switch (response.data.error.code) {
    case "invalid_request":
      throw new ORPCError("BAD_REQUEST");
    case "lease_lost":
    case "lease_busy":
      throw new ORPCError("CONFLICT");
    default:
      throw new ORPCError("BAD_GATEWAY");
  }
}
