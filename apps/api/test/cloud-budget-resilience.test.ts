import { expect, test } from "bun:test";
import {
  creditLedger,
  creditReservations,
  modelOperations,
  modelPricing,
  usageLedger,
} from "@kipivo/db/schema";
import { and, eq } from "drizzle-orm";
import { providerRuntime } from "../src/agent/pi-runtime";
import { availableCredits, grantCredits } from "../src/billing/credits";
import { configureEntitlements } from "../src/billing/entitlements";
import { harness, login, waitFor } from "./harness";

const quota = {
  maxBots: 1,
  maxConcurrentRuns: 1,
  monthlyMicrocents: 0,
  maxFileBytes: 1_000_000,
  sandboxMinutes: 0,
  retentionDays: 30,
};

test("cloud model 429, 500 and timeouts each release the real budget hold before retrying", async () => {
  const provider = "fixture-provider";
  const model = "fixture-model";
  const faults = [429, 500, "timeout"] as const;
  const calls: (typeof faults)[number][] = [];
  let fault: (typeof faults)[number] = 429;
  let readHold: (() => Promise<void>) | undefined;
  const runtime = providerRuntime({
    provider,
    model,
    apiKey: "fixture-key",
    baseUrl: "https://model.example.test/v1",
    async fetch(request) {
      expect(request instanceof Request ? request.url : String(request)).toBe(
        "https://model.example.test/v1/chat/completions",
      );
      calls.push(fault);
      await readHold!();
      if (fault === "timeout") throw new DOMException("Mock provider timed out", "TimeoutError");
      return new Response(null, { status: fault });
    },
  });
  const app = await harness({ botRuntime: runtime, settingsSecret: "fixture-settings-secret" });
  try {
    const { client, workspace } = await login(app.url);
    const scope = eq(creditReservations.workspaceId, workspace.id);
    const readReservations = () => app.db.select().from(creditReservations).where(scope);
    const readUsage = () =>
      app.db.select().from(usageLedger).where(eq(usageLedger.workspaceId, workspace.id));
    const credit = 70_000;
    await configureEntitlements(app.db, { free: quota, pro: quota, team: quota });
    await app.db.insert(modelPricing).values({
      provider,
      model,
      effectiveFrom: new Date(0),
      input: 1,
      output: 1,
      cacheRead: 1,
      cacheWrite: 1,
      reasoning: 1,
    });
    await app.db.transaction((tx) =>
      grantCredits(tx, {
        workspaceId: workspace.id,
        kind: "top_up",
        source: "pi_fault_fixture",
        amount: credit,
        purchaseAmount: 100,
        currency: "usd",
      }),
    );
    const observed: string[] = [];
    readHold = async () => {
      const pending = (await readReservations()).filter(({ finishedAt }) => finishedAt === null);
      expect(pending).toHaveLength(1);
      const hold = pending[0]!;
      expect(hold.amount).toBeGreaterThan(credit / 2);
      expect((await availableCredits(app.db, workspace.id)).available).toBe(credit - hold.amount);
      expect(await readUsage()).toEqual([
        expect.objectContaining({ id: hold.id, settledAt: null, estimatedMicrocents: hold.amount }),
      ]);
      observed.push(hold.id);
    };

    const bot = await client.bots.create({
      workspaceId: workspace.id,
      name: "Fixture",
      rolePrompt: "Respond to the test message.",
      runtimeMode: "cloud_pi",
      defaultExecutor: "mock",
    });
    for (const [index, injection] of faults.entries()) {
      fault = injection;
      const { message } = await client.messages.send({
        botId: bot.id,
        content: `Model failure fixture ${injection}`,
        dispatch: false,
      });
      const turn = await waitFor(
        () => client.messages.turn({ botId: bot.id, messageId: message.id }),
        ({ status }) => status === "failed" || status === "complete",
        `model failure ${injection}`,
      );
      expect(turn).toMatchObject({ status: "failed", runId: null, approvalId: null });
      expect(turn.reply?.content).toBe("The cloud Bot could not complete this reply.");
      expect(calls.slice(index * 2)).toEqual([injection, injection]);
      expect(await readUsage()).toEqual([]);
      expect(await availableCredits(app.db, workspace.id)).toEqual({
        available: credit,
        refundDebt: 0,
      });
    }

    expect(new Set(observed).size).toBe(6);
    const reservations = await readReservations();
    expect(reservations).toHaveLength(6);
    for (const hold of reservations) {
      expect(hold).toMatchObject({ charged: 0, finishedAt: expect.any(Date) });
      const changes = await app.db
        .select({ kind: creditLedger.kind, delta: creditLedger.delta })
        .from(creditLedger)
        .where(eq(creditLedger.reservationId, hold.id))
        .orderBy(creditLedger.id);
      expect(changes).toEqual([
        { kind: "reserve", delta: -hold.amount },
        { kind: "release", delta: hold.amount },
      ]);
    }
    expect(
      await app.db
        .select({ outcome: modelOperations.outcome })
        .from(modelOperations)
        .where(and(eq(modelOperations.provider, provider), eq(modelOperations.model, model))),
    ).toEqual(Array.from({ length: 6 }, () => ({ outcome: "failed" })));
  } finally {
    await app.close();
  }
}, 15_000);
