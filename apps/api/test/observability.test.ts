import { expect, test } from "bun:test";
import { approvals } from "@kipivo/db/schema";
import type { LogRecord } from "../src/observability";
import { harness, login } from "./harness";

test("security audit records committed login, credentials, Runner and approval changes with safe correlation IDs", async () => {
  const logs: LogRecord[] = [];
  const app = await harness({ log: (record) => logs.push(record) });
  try {
    const { client, workspace } = await login(app.url);
    const runner = await client.runners.register({
      workspaceId: workspace.id,
      name: "Fixture Runner",
    });
    await client.runners.revoke({ runnerId: runner.runnerId });
    const apiKey = "fixture-private-key-1234";
    const credential = await client.settings.addCredential({
      provider: "openai",
      label: "Fixture",
      apiKey,
      baseUrl: null,
      inputCentsPerMillion: 100,
      outputCentsPerMillion: 200,
    });
    await client.settings.removeCredential({ credentialId: credential.id });
    const bot = await client.bots.create({
      workspaceId: workspace.id,
      name: "Fixture Bot",
      rolePrompt: "Observe fixture approvals",
      defaultExecutor: "mock",
    });
    for (const [decision, status] of [
      ["approve", "approved"],
      ["reject", "rejected"],
    ] as const) {
      const [approval] = await app.db
        .insert(approvals)
        .values({
          botId: bot.id,
          workspaceId: workspace.id,
          kind: "external_action",
          payload: { target: { kind: "tool", value: "fixture" } },
        })
        .returning();
      await client.approvals.decide({ approvalId: approval!.id, decision });
      // An idempotent repeat has no second committed audit event.
      await client.approvals.decide({ approvalId: approval!.id, decision });
      expect(logs.filter(({ event }) => event === `approval_${status}`)).toEqual([
        expect.objectContaining({ approval_id: approval!.id, workspace_id: workspace.id }),
      ]);
    }
    const audits = logs.filter(({ category }) => category === "security_audit");
    expect(audits.map(({ event }) => event)).toEqual([
      "login_succeeded",
      "runner_registered",
      "runner_revoked",
      "provider_credential_added",
      "provider_credential_removed",
      "approval_approved",
      "approval_rejected",
    ]);
    for (const log of audits) {
      expect(log.request_id).toBeString();
      expect(logs).toContainEqual(
        expect.objectContaining({ event: "http_request", request_id: log.request_id }),
      );
    }
    const serialized = JSON.stringify(logs);
    expect(serialized).not.toContain(apiKey);
    expect(serialized).not.toContain(runner.runnerToken);
    const probe = await fetch(new URL("/readyz", app.url));
    expect(logs).toContainEqual(
      expect.objectContaining({
        event: "http_request",
        request_id: probe.headers.get("X-Request-Id"),
        status: 200,
      }),
    );
  } finally {
    await app.close();
  }
});

test("unhandled requests log their route and safe error summary without request or error secrets", async () => {
  const logs: LogRecord[] = [];
  const app = await harness({
    log: (record) => logs.push(record),
    storage: {
      adapter: {
        async put() {
          throw new TypeError("https://user:fixture-error-secret@example.test/private");
        },
        stream() {
          throw new Error("Unexpected read");
        },
        async delete() {},
      },
    },
  });
  try {
    const { cookie, workspace } = await login(app.url);
    const response = await fetch(
      new URL(`/api/files/${workspace.id}?secret=fixture-query-secret`, app.url),
      {
        method: "POST",
        headers: { cookie, "Content-Type": "text/plain", "X-Kipivo-Filename": "example.txt" },
        body: "fixture-body-secret",
      },
    );
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "INTERNAL_SERVER_ERROR" });
    expect(logs).toContainEqual(
      expect.objectContaining({
        event: "request_failed",
        request_id: response.headers.get("X-Request-Id"),
        method: "POST",
        path: "/api/files/:workspaceId",
        errorName: "TypeError",
        errorMessage: "An operation received an unexpected value.",
      }),
    );
    const serialized = JSON.stringify(logs);
    for (const secret of [
      cookie,
      "fixture-error-secret",
      "fixture-query-secret",
      "fixture-body-secret",
    ]) {
      expect(serialized).not.toContain(secret);
    }
  } finally {
    await app.close();
  }
});
