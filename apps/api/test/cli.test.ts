import { expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { deviceCode } from "@kipivo/db/schema";
import type { LogRecord } from "../src/observability";
import { FixtureRunner, harness, login, post, rpc, scenario, testOrigin } from "./harness";

const grantType = "urn:ietf:params:oauth:grant-type:device_code";

test("CLI Device Flow requires purpose-specific approval and mints a revocable workspace session", async () => {
  const logs: LogRecord[] = [];
  const app = await harness({ log: (record) => logs.push(record) });
  try {
    const { cookie, client, workspace } = await login(app.url);
    const other = await login(app.url);
    const issue = await post(app.url, "/api/auth/device/code", { client_id: "kipivo-cli-user" });
    expect(issue.status).toBe(200);
    const code = (await issue.json()) as {
      device_code: string;
      user_code: string;
      interval: number;
    };
    const grant = {
      client_id: "kipivo-cli-user",
      device_code: code.device_code,
      grant_type: grantType,
    };
    const pending = await post(app.url, "/api/auth/device/token", grant);
    expect(pending.status).toBe(400);
    expect(await pending.json()).toMatchObject({ error: "authorization_pending" });
    const page = await fetch(new URL("/device", app.url), { headers: { cookie } });
    const csrf = /name="csrf" value="([^"]+)"/.exec(await page.text())?.[1];
    const formCookie = page.headers.getSetCookie()[0]?.split(";")[0];
    expect(csrf).toBeTruthy();
    const form = (action: string) =>
      fetch(new URL("/device", app.url), {
        method: "POST",
        headers: { cookie: `${cookie}; ${formCookie}`, origin: testOrigin },
        body: new URLSearchParams({ csrf: csrf!, action, user_code: code.user_code }),
      });
    const review = await form("review");
    expect(await review.text()).toContain("Authorize CLI session");
    expect((await form("approve-runner")).status).toBe(400);
    expect((await form("approve-user")).status).toBe(200);
    expect(
      (
        await post(app.url, "/api/auth/device/runner-token", {
          ...grant,
          client_id: "kipivo-cli",
        })
      ).status,
    ).toBe(400);

    await app.db
      .update(deviceCode)
      .set({ lastPolledAt: new Date(Date.now() - (code.interval + 1) * 1000) })
      .where(eq(deviceCode.deviceCode, code.device_code));
    const exchanged = await post(app.url, "/api/auth/device/token", grant, {
      "user-agent": "kipivo-cli/test",
    });
    expect(exchanged.status).toBe(200);
    expect(exchanged.headers.get("cache-control")).toBe("no-store");
    const token = ((await exchanged.json()) as { access_token: string }).access_token;
    expect((await post(app.url, "/api/auth/device/token", grant)).status).toBe(400);
    const headers = { authorization: `Bearer ${token}` };
    const cli = rpc(app.url, headers);
    expect(await cli.workspaces.list({})).toEqual([workspace]);
    expect((await fetch(new URL("/ws/runner", app.url), { headers })).status).toBe(401);
    expect(
      (await fetch(new URL("/api/runner/logout", app.url), { method: "POST", headers })).status,
    ).toBe(401);
    await expect(cli.runs.listWorkspace({ workspaceId: other.workspace.id })).rejects.toMatchObject(
      { code: "NOT_FOUND" },
    );
    await expect(
      cli.approvals.listWorkspace({ workspaceId: other.workspace.id }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });

    const project = await client.projects.create({
      workspaceId: workspace.id,
      name: "CLI repo",
      repoUrl: "https://example.test/cli.git",
      defaultBranch: "main",
    });
    const run = await cli.runs.dispatch({
      workspaceId: workspace.id,
      projectId: project.id,
      title: "CLI run",
      prompt: "Mock fixture",
      executor: "mock",
      requiredLabels: ["local"],
    });
    expect(run).toMatchObject({ projectId: project.id, status: "queued" });
    expect(
      await cli.runs.listWorkspace({ workspaceId: workspace.id, status: "queued", limit: 1 }),
    ).toMatchObject([{ id: run.id, projectId: project.id }]);
    expect((await cli.runs.get({ runId: run.id })).workspaceId).toBe(workspace.id);
    await expect(
      cli.runs.dispatch({
        workspaceId: other.workspace.id,
        projectId: project.id,
        title: "Denied",
        prompt: "Denied",
        executor: "mock",
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });

    const sessions = await cli.account.listSessions({});
    const current = sessions.find(({ current }) => current);
    expect(current?.userAgent).toBe("kipivo-cli/test");
    const sessionId = current!.id;
    expect(await client.account.listSessions({})).toContainEqual(
      expect.objectContaining({ id: sessionId, current: false }),
    );
    const stream = await fetch(new URL(`/sse?topic=workspace:${workspace.id}`, app.url), {
      headers,
      signal: AbortSignal.timeout(3_000),
    });
    expect(stream.status).toBe(200);
    const reader = stream.body!.getReader();
    try {
      expect(new TextDecoder().decode((await reader.read()).value)).toBe(": connected\n\n");
      await cli.account.revokeSession({ sessionId });
      await client.runs.cancel({ runId: run.id });
      expect((await reader.read()).done).toBe(true);
    } finally {
      await reader.cancel();
    }
    await expect(cli.workspaces.list({})).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(await client.workspaces.list({})).toEqual([workspace]);
    for (const event of ["cli_session_created", "session_revoked"]) {
      expect(logs).toContainEqual(
        expect.objectContaining({ event, category: "security_audit", session_id: sessionId }),
      );
    }
    const serialized = JSON.stringify(logs);
    expect(serialized).not.toContain(token);
    expect(serialized).not.toContain(code.device_code);
  } finally {
    await app.close();
  }
}, 15_000);

test("runner unlink is scoped, idempotent and fenced against dispatch; runner logout revokes its token", async () => {
  const app = await harness();
  try {
    const s = await scenario(app.url);
    const args = { projectId: s.project.id };
    await expect(s.client.binding.unlink(args)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    const another = await s.client.runners.register({
      workspaceId: s.workspace.id,
      name: "another",
    });
    const otherDevice = rpc(app.url, { authorization: `Bearer ${another.runnerToken}` });
    await otherDevice.binding.link({ ...args, localPath: "/tmp/second" });
    const runner = new FixtureRunner(app.url, s.headers);
    try {
      await runner.hello();
      const run = await s.create();
      const command = await runner.take("run.start", run.id);
      expect(command.run_id).toBe(run.id);
      await expect(s.device.binding.unlink(args)).rejects.toMatchObject({ code: "CONFLICT" });
      expect(await otherDevice.binding.unlink(args)).toEqual({});
      expect(await otherDevice.binding.unlink(args)).toEqual({});
      expect(await s.client.binding.list(args)).toMatchObject([
        { runnerId: s.registration.runnerId },
      ]);
    } finally {
      runner.close();
    }
    const endpoint = new URL("/api/runner/logout", app.url);
    expect((await fetch(endpoint, { headers: s.headers, method: "POST" })).status).toBe(204);
    expect((await fetch(endpoint, { headers: s.headers, method: "POST" })).status).toBe(401);
    await expect(s.device.binding.unlink(args)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  } finally {
    await app.close();
  }
});
