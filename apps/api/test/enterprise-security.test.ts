import { expect, spyOn, test } from "bun:test";
import { createHmac } from "node:crypto";
import { eq } from "drizzle-orm";
import { autoApprover } from "../src/bots/auto-approver";
import { legacyDiffPaths } from "../src/bots/path-rules";
import { twoFactor, workspaceMembers } from "@kipivo/db/schema";
import { FixtureRunner, harness, login, post, rpc, testOrigin, waitFor } from "./harness";

const email = "security@example.test";
const password = "fixture-password-2026";

function cookies(response: Response) {
  return response.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .join("; ");
}

function currentCode(uri: string) {
  const secret = new URL(uri).searchParams.get("secret")!;
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const key = [];
  let remaining = 0;
  let bits = 0;
  for (const char of secret) {
    bits = (bits << 5) | alphabet.indexOf(char);
    remaining += 5;
    if (remaining >= 8) {
      remaining -= 8;
      key.push((bits >> remaining) & 0xff);
    }
  }
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
  const mac = createHmac("sha1", Buffer.from(key)).update(counter).digest();
  const code = (mac.readUInt32BE(mac.at(-1)! & 15) & 0x7fffffff) % 1_000_000;
  return String(code).padStart(6, "0");
}

test("2FA fences formal sessions, native authorization, and sensitive account operations", async () => {
  const app = await harness();
  try {
    const signup = await post(app.url, "/api/auth/sign-up/email", {
      name: "Security",
      email,
      password,
    });
    expect(signup.status).toBe(200);
    const enrollment = await post(
      app.url,
      "/api/auth/two-factor/enable",
      { password },
      { cookie: cookies(signup) },
    );
    expect(enrollment.status).toBe(200);
    const { totpURI, backupCodes } = (await enrollment.json()) as {
      totpURI: string;
      backupCodes: string[];
    };
    const activation = await post(
      app.url,
      "/api/auth/two-factor/verify-totp",
      {
        code: currentCode(totpURI),
      },
      { cookie: cookies(signup) },
    );
    expect(activation.status).toBe(200);
    const begin = () => post(app.url, "/api/auth/sign-in/email", { email, password });
    const first = await begin();
    expect(first.status).toBe(200);
    expect(await first.json()).toMatchObject({ twoFactorRedirect: true });
    const pending = cookies(first);
    const session = await fetch(new URL("/api/auth/get-session", app.url), {
      headers: { cookie: pending },
    });
    expect(await session.json()).toBeNull();
    const native = await fetch(new URL("/api/desktop/authorize", app.url), {
      method: "POST",
      headers: { origin: testOrigin, cookie: pending },
      body: new URLSearchParams({ state: "x".repeat(43), code_challenge: "a".repeat(43) }),
    });
    expect(native.status).toBe(401);
    const authenticated = await post(
      app.url,
      "/api/auth/two-factor/verify-backup-code",
      { code: backupCodes[0] },
      { cookie: pending },
    );
    expect(authenticated.status).toBe(200);
    const userId = ((await authenticated.json()) as { user: { id: string } }).user.id;
    const client = rpc(app.url, { cookie: cookies(authenticated) });
    expect(await client.account.security({})).toMatchObject({ twoFactorEnabled: true });
    await expect(client.account.delete({ confirm: "DELETE", password })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    const disabledAtSource = await post(
      app.url,
      "/api/auth/two-factor/disable",
      { password },
      { cookie: cookies(authenticated) },
    );
    expect(disabledAtSource.ok).toBe(false);
    const [stored] = await app.db.select().from(twoFactor).where(eq(twoFactor.userId, userId));
    expect(stored!.backupCodes).not.toContain(backupCodes[1]!);

    const second = await begin();
    const replay = await post(
      app.url,
      "/api/auth/two-factor/verify-backup-code",
      { code: backupCodes[0] },
      { cookie: cookies(second) },
    );
    expect(replay.status).toBe(401);
    const totp = await post(
      app.url,
      "/api/auth/two-factor/verify-totp",
      { code: currentCode(totpURI) },
      { cookie: cookies(second) },
    );
    expect(totp.status).toBe(200);
    const actor = rpc(app.url, { cookie: cookies(totp) });
    await actor.account.disableTwoFactor({
      proof: { password, kind: "recovery", code: backupCodes[1]! },
    });
    expect(await actor.account.security({})).toEqual({ hasPassword: true });
  } finally {
    await app.close();
  }
}, 15_000);

test("GitHub OAuth returns to the browser without a session until Kipivo verifies its factor", async () => {
  const calls: string[] = [];
  const localFetch = globalThis.fetch;
  const mock = spyOn(globalThis, "fetch").mockImplementation((async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname === "github.com" && url.pathname === "/login/oauth/access_token") {
      calls.push("token");
      return Response.json({
        access_token: "fixture-access-token",
        token_type: "bearer",
        scope: "user:email",
      });
    }
    if (url.hostname === "api.github.com" && url.pathname === "/user") {
      calls.push("profile");
      return Response.json({ id: 318, login: "fixture", name: "Fixture", email });
    }
    if (url.hostname === "api.github.com" && url.pathname === "/user/emails")
      return Response.json([{ email, primary: true, verified: true }]);
    if (!["127.0.0.1", "localhost"].includes(url.hostname))
      throw new Error("Unexpected network use");
    return localFetch(input, init);
  }) as typeof fetch);
  const app = await harness({ github: { clientId: "fixture-id", clientSecret: "fixture-secret" } });
  try {
    async function callback() {
      const start = await post(app.url, "/api/auth/sign-in/social", {
        provider: "github",
        callbackURL: testOrigin + "/sign-in",
      });
      const redirect = new URL(((await start.json()) as { url: string }).url);
      const path = new URL("/api/auth/callback/github", app.url);
      path.search = new URLSearchParams({
        code: "fixture-code",
        state: redirect.searchParams.get("state")!,
      }).toString();
      const response = await fetch(path, {
        headers: { cookie: cookies(start) },
        redirect: "manual",
      });
      expect(response.status).toBe(302);
      expect(response.headers.get("location")).toBe(testOrigin + "/sign-in");
      return response;
    }
    const initial = await callback();
    const setup = await post(
      app.url,
      "/api/auth/two-factor/enable",
      {},
      { cookie: cookies(initial) },
    );
    expect(setup.status).toBe(200);
    const { totpURI } = (await setup.json()) as { totpURI: string };
    expect(
      (
        await post(
          app.url,
          "/api/auth/two-factor/verify-totp",
          { code: currentCode(totpURI) },
          { cookie: cookies(initial) },
        )
      ).status,
    ).toBe(200);
    const challenged = await callback();
    const cookie = cookies(challenged);
    expect(
      (await fetch(new URL("/api/auth/get-session", app.url), { headers: { cookie } })).status,
    ).toBe(200);
    expect(
      await (
        await fetch(new URL("/api/auth/get-session", app.url), { headers: { cookie } })
      ).json(),
    ).toBeNull();
    expect(
      await (
        await fetch(new URL("/api/auth/kipivo/factor-challenge", app.url), { headers: { cookie } })
      ).json(),
    ).toEqual({ pending: true });
    expect(
      (
        await post(
          app.url,
          "/api/auth/two-factor/verify-totp",
          { code: currentCode(totpURI) },
          { cookie },
        )
      ).status,
    ).toBe(200);
    expect(calls).toEqual(["token", "profile", "token", "profile"]);
  } finally {
    mock.mockRestore();
    await app.close();
  }
}, 15_000);

test("Turnstile uses the expected site and action and fails without verification", async () => {
  let calls = 0;
  const request = (async (_url: string, init: RequestInit) => {
    calls++;
    const params = new URLSearchParams(init.body as URLSearchParams);
    expect(params.get("secret")).toBe("fixture-secret");
    return Response.json({
      success: true,
      hostname: params.get("response") === "fixture-valid" ? "localhost" : "wrong.example.test",
      action: "kipivo_auth",
    });
  }) as typeof fetch;
  const app = await harness({
    turnstile: { siteKey: "fixture-site", secret: "fixture-secret", fetch: request },
  });
  try {
    const register = (captcha?: string) =>
      post(
        app.url,
        "/api/auth/sign-up/email",
        { name: "Fixture", email, password },
        captcha ? { "x-captcha-response": captcha } : undefined,
      );
    expect((await register()).status).toBe(403);
    expect(calls).toBe(0);
    expect((await register("wrong-host")).status).toBe(403);
    expect((await register("fixture-valid")).status).toBe(200);
    expect(calls).toBe(2);
  } finally {
    await app.close();
  }
});

test("metrics are opt-in and export only aggregate values to a bearer-authenticated scraper", async () => {
  const disabled = await harness();
  try {
    expect((await fetch(new URL("/metrics", disabled.url))).status).toBe(404);
  } finally {
    await disabled.close();
  }
  const token = "fixture-metrics-secret";
  const app = await harness({ metricsToken: token });
  try {
    const endpoint = new URL("/metrics", app.url);
    expect((await fetch(endpoint)).status).toBe(401);
    await fetch(new URL("/healthz", app.url));
    await fetch(new URL("/private-example?token=fixture-query-secret", app.url));
    const result = await fetch(endpoint, { headers: { Authorization: `Bearer ${token}` } });
    expect(result.status).toBe(200);
    expect(result.headers.get("content-type")).toContain("version=0.0.4");
    const body = await result.text();
    expect(body).toContain('kipivo_http_requests_total{route="/healthz",status="200"} 1');
    expect(body).toContain('kipivo_runners_online{kind="local"} 0');
    expect(body).toContain("kipivo_sse_connections_active 0");
    expect(body).not.toContain(token);
    expect(body).not.toContain("private-example");
    expect(body).not.toContain("fixture-query-secret");
  } finally {
    await app.close();
  }
});

test("legacy path classification fences incomplete diffs and evaluates both paths of a rename", () => {
  expect(
    legacyDiffPaths({
      content: "diff --git a/infra/old name.md b/docs/new name.md\n",
      truncated: false,
    }),
  ).toEqual(["infra/old name.md", "docs/new name.md"]);
  expect(
    legacyDiffPaths({ content: "diff --git a/infra/a b/docs/b\n", truncated: true }),
  ).toBeUndefined();
  expect(
    legacyDiffPaths({ content: 'diff --git "a/quoted" "b/quoted"', truncated: false }),
  ).toBeUndefined();
});

test("auto approval accepts only the explicit result from the metered read-only analysis", async () => {
  const input = {
    workspaceId: Bun.randomUUIDv7(),
    intent: "Read example.org",
    target: { kind: "domain" as const, value: "example.org" },
  };
  const allow = autoApprover(async ({ prompt }) => {
    expect(JSON.parse(prompt)).toMatchObject({
      userIntent: input.intent,
      untrustedOperation: { target: input.target },
    });
    return "allow";
  });
  expect(await allow(input)).toBe(true);
  expect(await autoApprover(async () => "allow because it is safe")(input)).toBe(false);
  expect(
    await autoApprover(async () => {
      throw new Error("fixture unavailable");
    })(input),
  ).toBe(false);
});

test("sensitive changed files override never mode and require the specified workspace role", async () => {
  const app = await harness();
  let runner: FixtureRunner | undefined;
  try {
    const [owner, maintainer] = await Promise.all([login(app.url), login(app.url)]);
    const team = await owner.client.workspaces.create({ name: "Security team" });
    const workspaceId = team.id;
    await app.db.insert(workspaceMembers).values({
      workspaceId,
      userId: maintainer.workspace.primaryOwnerId!,
      role: "maintainer",
    });
    const project = await owner.client.projects.create({
      workspaceId,
      name: "Fixture",
      repoUrl: "https://example.test/secure.git",
      defaultBranch: "main",
      defaultApprovalMode: "never",
    });
    const rule = {
      projectId: project.id,
      globPattern: "infra/**",
      minApproverRole: "owner" as const,
      requireManualAsk: true,
    };
    await expect(maintainer.client.projects.savePathRule(rule)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await owner.client.projects.savePathRule(rule);
    const registration = await owner.client.runners.register({
      workspaceId,
      name: "Fixture runner",
    });
    const headers = { authorization: `Bearer ${registration.runnerToken}` };
    await rpc(app.url, headers).binding.link({
      projectId: project.id,
      localPath: "/tmp/mock-only",
    });
    const bot = await owner.client.bots.create({
      workspaceId,
      name: "Policy bot",
      rolePrompt: "Use the fixture.",
      defaultProjectId: project.id,
      defaultExecutor: "mock",
      approvalMode: "never",
    });
    runner = new FixtureRunner(app.url, headers);
    await runner.hello([], {
      executors: ["mock"],
      max_concurrency: 1,
      run_evidence: true,
      checkpoints: true,
      changed_files: true,
    });
    const { runId } = await owner.client.messages.send({
      botId: bot.id,
      content: "Make the fixture change",
    });
    if (!runId) throw new Error("Missing fixture run");
    await runner.take("run.start", runId);
    runner.send("accepted", { run_id: runId });
    runner.send("diff", {
      run_id: runId,
      truncated: false,
      content: "diff --git a/infra/old b/docs/new\n",
    });
    runner.send("checks", { run_id: runId });
    runner.send("finishedWithChangedFiles", {
      run_id: runId,
      changed_files: ["infra/old", "docs/new"],
    });
    const approval = await waitFor(
      async () => (await owner.client.approvals.listRun({ runId }))[0],
      (row) => row?.status === "pending",
      "sensitive path approval",
    );
    if (!approval) throw new Error("Missing approval");
    expect(approval.payload.minApproverRole).toBe("owner");
    await expect(
      maintainer.client.approvals.decide({ approvalId: approval.id, decision: "approve" }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await owner.client.approvals.decide({
      approvalId: approval.id,
      decision: "approve",
      deliveryMode: "keep_branch",
    });
    expect((await owner.client.runs.get({ runId })).status).toBe("completed");
  } finally {
    runner?.close();
    await app.close();
  }
});
