import {
  browserFrame,
  browserInput,
  id,
  takeoverLease,
  takeoverLeaseState,
  takeoverReason,
  type BrowserInput,
} from "@kipivo/protocol";
import { ORPCError } from "@orpc/server";
import { z } from "zod";
import type { Db } from "@kipivo/db/factory";
import type { PushApproval } from "../push";
import { authenticateRunner } from "../runners/runner-tokens";
import { callTakeoverBroker, type TakeoverBrowser } from "./takeover-broker";
import {
  openRunTakeover,
  ownedRunTakeover,
  resolveRunTakeover,
  type TakeoverRecord,
} from "./takeover-records";

export { closeRunTakeovers } from "./takeover-records";

type ApprovalRef = { approvalId: string };
type Lease = z.infer<typeof takeoverLease>;
const approvalRef = z.strictObject({ approvalId: id });
const inputRequest = takeoverLease.extend({ input: browserInput });
const requestBody = z.strictObject({ reason: takeoverReason });
const brokerLeaseState = takeoverLeaseState.omit({ leaseId: true });

interface TakeoverServices {
  db: Db;
  browser: TakeoverBrowser;
  changed: (workspaceId: string, runId: string) => Promise<void>;
  notifyTakeover: (approval: PushApproval) => void | Promise<void>;
}

function parseInput<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) throw new ORPCError("BAD_REQUEST");
  return result.data;
}

function parseBrokerOutput<T>(schema: z.ZodType<T>, output: unknown): T {
  const result = schema.safeParse(output);
  if (!result.success) throw new ORPCError("BAD_GATEWAY");
  return result.data;
}

function toBrokerInput(input: BrowserInput) {
  if (input.type === "type") return { type: "text", text: input.text };
  if (input.type === "key" && input.key === "Space") return { ...input, key: " " };
  return input;
}

export function createTakeoverService({ db, browser, changed, notifyTakeover }: TakeoverServices) {
  async function updateLease(userId: string, input: Lease, op: "claim" | "renew") {
    const lease = parseInput(takeoverLease, input);
    return db.transaction(async (tx) => {
      const run = await ownedRunTakeover(tx, userId, lease.approvalId);
      const state = parseBrokerOutput(
        brokerLeaseState,
        await callTakeoverBroker(browser, run.computerId, { op, ...lease }, tx),
      );
      return { ...state, leaseId: lease.leaseId };
    });
  }

  return {
    async request(headers: Headers, body: unknown) {
      const runner = await authenticateRunner(db, headers);
      if (runner.kind !== "sandbox") throw new ORPCError("FORBIDDEN");
      const { reason } = parseInput(requestBody, body);
      const result = await db.transaction((tx) => openRunTakeover(tx, runner, reason));
      if (result.notice) {
        const { notice, runId } = result;
        void Promise.allSettled([
          Promise.resolve().then(() => changed(notice.workspaceId, runId)),
          Promise.resolve().then(() => notifyTakeover(notice)),
        ]);
      }
      return { approvalId: result.approvalId };
    },
    async observe(userId: string, input: ApprovalRef) {
      const approval = parseInput(approvalRef, input);
      return db.transaction(async (tx) => {
        const run = await ownedRunTakeover(tx, userId, approval.approvalId);
        return parseBrokerOutput(
          browserFrame,
          await callTakeoverBroker(browser, run.computerId, { op: "observe", ...approval }, tx),
        );
      });
    },
    takeover: (userId: string, input: Lease) => updateLease(userId, input, "claim"),
    renew: (userId: string, input: Lease) => updateLease(userId, input, "renew"),
    async input(userId: string, input: Lease & { input: BrowserInput }) {
      const payload = parseInput(inputRequest, input);
      await db.transaction(async (tx) => {
        const run = await ownedRunTakeover(tx, userId, payload.approvalId);
        const input = toBrokerInput(payload.input);
        await callTakeoverBroker(
          browser,
          run.computerId,
          {
            op: "input",
            ...payload,
            input,
          },
          tx,
        );
      });
      return {};
    },
    async release(userId: string, input: Lease) {
      const lease = parseInput(takeoverLease, input);
      const run = await db.transaction(async (tx) => {
        const run = await ownedRunTakeover(tx, userId, lease.approvalId);
        await callTakeoverBroker(browser, run.computerId, { op: "release", ...lease }, tx);
        await resolveRunTakeover(tx, lease.approvalId, userId);
        return run;
      });
      await Promise.allSettled([changed(run.workspaceId, run.runId)]);
      return {};
    },
    async revoke(records: TakeoverRecord[]) {
      // Best effort after the transition commits. Until the broker's TTL releases a
      // lease, the persisted Run status already prevents further user input via RPC.
      await Promise.allSettled(
        records.map(({ computerId, approvalId }) =>
          callTakeoverBroker(browser, computerId, { op: "revoke", approvalId }),
        ),
      );
    },
  };
}

export type TakeoverService = ReturnType<typeof createTakeoverService>;
