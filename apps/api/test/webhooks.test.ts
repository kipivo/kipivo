import { expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { eq } from "drizzle-orm";
import { expireDueApprovals } from "../src/bots/bot-approvals";
import { approvals, runs, webhookTriggers } from "@kipivo/db/schema";
import { FixtureRunner, harness, scenario, waitFor } from "./harness";

const payloads = {
  github: {
    action: "created",
    issue: { title: "Regression" },
    comment: { body: "@kipivo investigate" },
  },
  sentry: {
    action: "triggered",
    data: { issue: { title: "Error", webUrl: "https://sentry.invalid/issues/1" } },
  },
  generic: { event: "build.failed", title: "Fixture build", details: "evidence" },
};

test("webhooks verify the three signature formats, deduplicate, and fence unattended execution", async () => {
  const app = await harness();
  const owner = await scenario(app.url);
  const outsider = await scenario(app.url);
  let runner = new FixtureRunner(app.url, owner.headers);
  try {
    const bot = await owner.client.bots.create({
      workspaceId: owner.workspace.id,
      defaultProjectId: owner.project.id,
      name: "Hooks",
      defaultExecutor: "mock",
      approvalMode: "never",
      rolePrompt: "Private sentinel from Bot settings",
    });
    const configure = (provider: keyof typeof payloads) =>
      owner.client.webhooks.create({
        botId: bot.id,
        provider,
        eventFilter: { events: [] },
        enabled: true,
        promptTemplate: "Investigate the test event.",
      });
    const deliver = (
      trigger: Awaited<ReturnType<typeof configure>>,
      id: string,
      body: unknown,
      tamper = false,
    ) => {
      const raw = JSON.stringify(body);
      const mac = createHmac("sha256", trigger.secret)
        .update(trigger.provider === "generic" ? id + "." + raw : raw)
        .digest("hex");
      const signatures: Record<keyof typeof payloads, Record<string, string>> = {
        github: {
          "x-hub-signature-256": "sha256=" + mac,
          "x-github-event": "issue_comment",
          "x-github-delivery": id,
        },
        sentry: { "sentry-hook-signature": mac },
        generic: { "x-kipivo-signature-256": "sha256=" + mac, "x-kipivo-delivery": id },
      };
      return fetch(new URL(new URL(trigger.url).pathname, app.url), {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...signatures[trigger.provider as keyof typeof signatures],
        },
        body: tamper ? raw + " " : raw,
      });
    };
    await runner.hello();
    const legacyOnly = await configure("generic");
    expect(await (await deliver(legacyOnly, "legacy", payloads.generic)).json()).toEqual({
      status: "failed",
    });
    expect(await owner.client.webhooks.deliveries({ triggerId: legacyOnly.id })).toMatchObject([
      { runId: null, status: "failed" },
    ]);
    runner.close();
    runner = new FixtureRunner(app.url, owner.headers);
    await runner.hello([], {
      executors: ["mock"],
      max_concurrency: 3,
      approval_requests: true,
      webhook_isolation: ["mock"],
    });
    for (const provider of ["github", "sentry", "generic"] as const) {
      const trigger = await configure(provider);
      expect((await deliver(trigger, "wrong", payloads[provider], true)).status).toBe(401);
      const retries = await Promise.all([
        deliver(trigger, "one", payloads[provider]),
        deliver(trigger, "one", payloads[provider]),
      ]);
      const statuses = await Promise.all(
        retries.map(async (response) => (await response.json()).status),
      );
      expect(statuses.sort()).toEqual(["accepted", "ignored"]);
      const [record] = await owner.client.webhooks.deliveries({ triggerId: trigger.id });
      const runId = record!.runId!;
      const frame = await runner.take("run.start", runId);
      expect(frame).toMatchObject({
        webhook_isolation: true,
        prompt: expect.stringContaining("untrusted external event data"),
      });
      expect(frame).not.toMatchObject({ prompt: expect.stringContaining("Private sentinel") });
      expect((await app.db.select().from(runs).where(eq(runs.id, runId)))[0]?.dispatchSource).toBe(
        "webhook",
      );
      const stored = (
        await app.db.select().from(webhookTriggers).where(eq(webhookTriggers.id, trigger.id))
      )[0];
      expect(stored?.encryptedSecret).not.toContain(trigger.secret);
      await expect(
        outsider.client.webhooks.deliveries({ triggerId: trigger.id }),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
      if (provider === "github") {
        expect(await (await deliver(trigger, "relabelled", payloads.github)).json()).toEqual({
          status: "ignored",
        });
        runner.send("accepted", { run_id: runId });
        await owner.waitStatus(runId, "running");
        const requestId = Bun.randomUUIDv7();
        runner.send("approvalRequest", { run_id: runId, request_id: requestId });
        const pending = await waitFor(
          async () =>
            (await owner.client.approvals.listRun({ runId })).find(
              ({ status }) => status === "pending",
            ),
          Boolean,
          "forced unattended approval",
        );
        expect(Date.parse(pending!.expiresAt!) - Date.now()).toBeGreaterThan(29 * 60_000);
        expect(Date.parse(pending!.expiresAt!) - Date.now()).toBeLessThanOrEqual(30 * 60_000);
        await app.db
          .update(approvals)
          .set({ expiresAt: new Date(Date.now() - 1) })
          .where(eq(approvals.id, pending!.id));
        await expireDueApprovals(app.db);
        expect(await owner.client.approvals.get({ approvalId: pending!.id })).toMatchObject({
          status: "expired",
        });
        runner.send("diff", { run_id: runId });
        runner.send("checks", { run_id: runId });
        runner.send("finished", { run_id: runId });
        await owner.waitStatus(runId, "awaiting_review");
        expect(await owner.client.approvals.listRun({ runId })).toContainEqual(
          expect.objectContaining({
            status: "pending",
            kind: "merge_diff",
            expiresAt: expect.any(String),
          }),
        );
      }
      const rotated = await owner.client.webhooks.rotate({ triggerId: trigger.id });
      expect(rotated.secret).not.toBe(trigger.secret);
      expect(
        (await deliver(trigger, "rotated", { ...payloads[provider], extra: true })).status,
      ).toBe(401);
    }
  } finally {
    runner.close();
    await app.close();
  }
});
