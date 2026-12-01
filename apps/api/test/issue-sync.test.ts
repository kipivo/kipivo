import { expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { request as httpRequest, type IncomingMessage, type RequestOptions } from "node:http";
import type { request as httpsRequest } from "node:https";
import { and, eq } from "drizzle-orm";
import { issueLinks, issueOutbox, workspaceMembers } from "@kipivo/db/schema";
import { writeIssue } from "../src/issues/issue-api";
import { FixtureRunner, harness, login, scenario, waitFor } from "./harness";

const settings = {
  target: "fixture/repo",
  label: "kipivo",
  commentEnabled: true,
  transition: "closed",
};
const credentials = "fixture-key";

test("only a Workspace owner can re-enable a paused Issue comment trigger", async () => {
  const app = await harness();
  try {
    const [owner, maintainer] = await Promise.all([login(app.url), login(app.url)]);
    const { id: workspaceId } = await owner.client.workspaces.create({ name: "Issue fixtures" });
    await app.db.insert(workspaceMembers).values({
      workspaceId,
      userId: maintainer.workspace.primaryOwnerId!,
      role: "maintainer",
    });
    const project = await owner.client.projects.create({
      workspaceId,
      name: "Issue fixtures",
      repoUrl: "https://example.test/fixture.git",
      defaultBranch: "main",
    });
    const bot = await owner.client.bots.create({
      workspaceId,
      defaultProjectId: project.id,
      name: "Issue fixtures",
      defaultExecutor: "mock",
      rolePrompt: "Inspect fixture events.",
    });
    const triggerFields = { eventFilter: { events: [] }, promptTemplate: "Inspect the fixture." };
    const { id: triggerId } = await owner.client.webhooks.create({
      botId: bot.id,
      provider: "github",
      ...triggerFields,
      enabled: true,
    });
    await owner.client.webhooks.configureIssues({
      triggerId,
      issues: settings,
      apiKey: credentials,
    });
    const update = (actor: typeof owner, enabled: boolean) =>
      actor.client.webhooks.update({ triggerId, ...triggerFields, enabled });
    expect(await update(maintainer, false)).toMatchObject({ enabled: false });
    await expect(update(maintainer, true)).rejects.toMatchObject({
      status: 403,
      code: "FORBIDDEN",
    });
    expect(await owner.client.webhooks.list({ botId: bot.id })).toMatchObject([{ enabled: false }]);

    expect(await update(owner, true)).toMatchObject({ enabled: true });
    await owner.client.webhooks.configureIssues({
      triggerId,
      issues: { ...settings, commentEnabled: false, transition: undefined },
    });
    await update(maintainer, false);
    expect(await update(maintainer, true)).toMatchObject({ enabled: true });
  } finally {
    await app.close();
  }
});

test("signed Issue labels dispatch once and fixed summaries and approved merge updates use mock HTTP", async () => {
  const calls: { method: string; body?: unknown }[] = [];
  let remoteState = "open";
  const tracker = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const path = new URL(request.url).pathname;
      if (!/^\/repos\/fixture\/repo\/issues\/\d+(?:\/comments)?$/.test(path))
        return new Response(null, { status: 404 });
      const method = request.method;
      calls.push({ method, ...(method !== "GET" && { body: await request.json() }) });
      if (method === "GET") return Response.json({ state: remoteState });
      return Response.json({ ok: true });
    },
  });
  const app = await harness({
    issueTransport: {
      resolve: async () => [{ address: "93.184.215.14" }],
      requestHttps: ((options: RequestOptions, callback: (response: IncomingMessage) => void) =>
        httpRequest(
          { ...options, hostname: "127.0.0.1", port: tracker.port },
          callback,
        )) as typeof httpsRequest,
    },
  });
  const s = await scenario(app.url);
  const runner = new FixtureRunner(app.url, s.headers);
  try {
    const bot = await s.client.bots.create({
      workspaceId: s.workspace.id,
      defaultProjectId: s.project.id,
      name: "Mock Issue triage",
      defaultExecutor: "mock",
      approvalMode: "never",
      rolePrompt: "Private bot context sentinel",
    });
    const webhook = await s.client.webhooks.create({
      botId: bot.id,
      provider: "github",
      eventFilter: { events: [] },
      enabled: true,
      promptTemplate: "Inspect the fixture event.",
    });
    expect(webhook.issues).toBeUndefined();
    await s.client.webhooks.configureIssues({
      triggerId: webhook.id,
      issues: settings,
      apiKey: credentials,
    });
    await runner.hello([], {
      executors: ["mock"],
      max_concurrency: 3,
      webhook_isolation: ["mock"],
    });
    function signed(payload: object, delivery: string, event = "issues", badSignature = false) {
      const body = JSON.stringify(payload);
      const sha = createHmac("sha256", webhook.secret).update(body).digest("hex");
      return fetch(new URL(new URL(webhook.url).pathname, app.url), {
        method: "POST",
        body,
        headers: {
          "x-hub-signature-256": "sha256=" + sha,
          "x-github-delivery": delivery,
          "x-github-event": event,
        },
        ...(badSignature && { body: body + " " }),
      });
    }
    function labeled(number: number, token = "") {
      return {
        action: "labeled",
        label: { name: "kipivo" },
        repository: { full_name: settings.target },
        issue: {
          number,
          state: "open",
          title: "Fixture label event",
          body: "External payload sentinel" + token,
        },
      };
    }
    expect((await signed(labeled(1), "bad", "issues", true)).status).toBe(401);
    const deliveries = await Promise.all([
      signed(labeled(1), "one"),
      signed(labeled(1, " changed"), "two"),
    ]);
    expect(
      (
        await Promise.all(deliveries.map(async (response) => (await response.json()).status))
      ).sort(),
    ).toEqual(["accepted", "ignored"]);
    expect(await app.db.select().from(issueLinks)).toHaveLength(1);
    const phases = (runId: string, phase: "awaiting_review" | "merged") =>
      waitFor(
        async () =>
          (
            await app.db
              .select()
              .from(issueOutbox)
              .where(and(eq(issueOutbox.runId, runId), eq(issueOutbox.phase, phase)))
          )[0],
        (row) => row?.status === "sent" || row?.status === "conflict",
        "issue outbox result",
      );
    async function ready() {
      const delivery = (await s.client.webhooks.deliveries({ triggerId: webhook.id })).find(
        (row) => row.runId,
      );
      const runId = delivery!.runId!;
      const started = await runner.take("run.start", runId);
      expect(started).toMatchObject({
        webhook_isolation: true,
        prompt: expect.stringContaining("untrusted"),
      });
      runner.send("accepted", { run_id: runId });
      await s.waitStatus(runId, "running");
      runner.send("diff", { run_id: runId, content: "PRIVATE DIFF" });
      runner.send("checks", {
        run_id: runId,
        content: JSON.stringify([
          { name: "PRIVATE CHECK NAME", status: "passed", stdout: "PRIVATE STDOUT" },
        ]),
      });
      runner.send("finished", { run_id: runId, summary: "PRIVATE MODEL SUMMARY" });
      const approval = await waitFor(
        async () =>
          (await s.client.approvals.listRun({ runId })).find((row) => row.status === "pending"),
        Boolean,
        "issue approval",
      );
      expect(await phases(runId, "awaiting_review")).toMatchObject({ status: "sent" });
      return { runId, approval: approval! };
    }
    async function merge({ runId, approval }: Awaited<ReturnType<typeof ready>>) {
      expect(approval.payload.issueTransition).toMatchObject({
        provider: "github",
        target: "closed",
      });
      await s.client.approvals.decide({
        approvalId: approval.id,
        decision: "approve",
        confirmIssueTransition: true,
      });
      await runner.take("run.merge", runId);
      runner.send("merged", { run_id: runId });
      await s.waitStatus(runId, "merged");
      return phases(runId, "merged");
    }
    const first = await ready();
    expect(calls).toHaveLength(1);
    expect(JSON.stringify(calls)).not.toMatch(/PRIVATE|sentinel/);
    const body = (calls[0]?.body as { body: string } | undefined)?.body;
    expect(body).toContain("Checks: 1 passed");
    expect(body).toContain("kipivo-run:" + first.runId + ":awaiting_review");
    expect(
      await (
        await signed(
          { action: "created", comment: { body: "kipivo-run:" + first.runId + " @kipivo" } },
          "feedback",
          "issue_comment",
        )
      ).json(),
    ).toMatchObject({ status: "ignored" });
    expect(await merge(first)).toMatchObject({ status: "sent" });
    expect(calls.at(-1)).toEqual({ method: "PATCH", body: { state: "closed" } });

    expect(await (await signed(labeled(2), "third")).json()).toMatchObject({ status: "accepted" });
    const second = await ready();
    remoteState = "closed";
    expect(await merge(second)).toMatchObject({ status: "conflict" });
    expect(calls.filter(({ method }) => method === "PATCH")).toHaveLength(1);
  } finally {
    runner.close();
    await app.close();
    await tracker.stop(true);
  }
}, 20_000);

test("Issue outbound policy rejects private DNS before opening an HTTP connection", async () => {
  let contacted = false;
  await expect(
    writeIssue(
      { provider: "github", externalId: "1", externalStatus: "open" },
      settings,
      credentials,
      { comment: "Safe fixture" },
      {
        resolve: async () => [{ address: "127.0.0.1" }],
        requestHttps: (() => {
          contacted = true;
          throw new Error("Unexpected network");
        }) as typeof httpsRequest,
      },
    ),
  ).rejects.toThrow();
  expect(contacted).toBe(false);
});

test("Linear and Jira Issue adapters authenticate signed events and write through mock HTTP", async () => {
  const requests: { method: string; path: string; body: unknown }[] = [];
  const tracker = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const path = new URL(request.url).pathname;
      const body = request.method === "POST" ? await request.json() : null;
      requests.push({ method: request.method, path, body });
      if (path === "/graphql") {
        const query = String(body?.query);
        return Response.json({
          data: query.includes("commentCreate")
            ? { commentCreate: { success: true } }
            : query.includes("issueUpdate")
              ? { issueUpdate: { success: true } }
              : { issue: { state: { id: "started" } } },
        });
      }
      return Response.json({ fields: { status: { id: "1" } } });
    },
  });
  const transport = {
    resolve: async () => [{ address: "93.184.215.14" }],
    requestHttps: ((options: RequestOptions, callback: (response: IncomingMessage) => void) =>
      httpRequest(
        { ...options, hostname: "127.0.0.1", port: tracker.port },
        callback,
      )) as typeof httpsRequest,
  };
  const { verifyWebhook, webhookEvent } = await import("../src/channels/webhook-events");
  try {
    for (const provider of ["linear", "jira"] as const) {
      const linear = provider === "linear";
      const options = linear
        ? { target: "team", label: "label-id", transition: "done", commentEnabled: true }
        : {
            target: "QA",
            site: "https://qa.atlassian.net",
            label: "kipivo",
            transition: "31",
            commentEnabled: true,
          };
      const payload = linear
        ? {
            type: "Issue",
            action: "update",
            webhookTimestamp: Date.now(),
            updatedFrom: { labelIds: [] },
            data: {
              id: "issue-a",
              identifier: "QA-1",
              teamId: "team",
              stateId: "started",
              labelIds: ["label-id"],
            },
          }
        : {
            webhookEvent: "jira:issue_updated",
            changelog: { items: [{ field: "labels" }] },
            issue: {
              key: "QA-1",
              fields: { project: { key: "QA" }, status: { id: "1" }, labels: ["kipivo"] },
            },
          };
      const raw = new TextEncoder().encode(JSON.stringify(payload));
      const sha = createHmac("sha256", credentials).update(raw).digest("hex");
      const headers = new Headers(
        linear
          ? { "linear-signature": sha, "linear-delivery": "linear-01" }
          : { "x-hub-signature": "sha256=" + sha, "x-atlassian-webhook-identifier": "jira-01" },
      );
      expect(verifyWebhook(provider, headers, raw, credentials)?.deliveryId).toBe(provider + "-01");
      expect(verifyWebhook(provider, headers, raw, "incorrect")).toBeUndefined();
      const linked = webhookEvent(provider, headers, raw, options)?.issue;
      expect(linked).toMatchObject({ provider, externalId: linear ? "issue-a" : "QA-1" });
      const outbound = { ...linked!, externalStatus: linked!.status };
      expect(
        await writeIssue(outbound, options, credentials, { comment: "Safe fixture" }, transport),
      ).toBe("sent");
      expect(
        await writeIssue(
          outbound,
          options,
          credentials,
          { transition: options.transition },
          transport,
        ),
      ).toBe("sent");
    }
    expect(requests.map((entry) => entry.path)).toEqual([
      "/graphql",
      "/graphql",
      "/graphql",
      "/rest/api/3/issue/QA-1/comment",
      "/rest/api/3/issue/QA-1",
      "/rest/api/3/issue/QA-1/transitions",
    ]);
  } finally {
    await tracker.stop(true);
  }
});
