import { expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { credentialsVault } from "../src/integrations/credentials";
import { rotateCredentials } from "../src/integrations/rotate-credentials";
import {
  mcpServers,
  messages,
  providerCredentials,
  webhookTriggers,
  workspaces,
} from "@kipivo/db/schema";
import { harness, login, post, testOrigin } from "./harness";

const fixtureSecret = "old-master-fixture";
const nextSecret = "updated-master-fixture";
const legacySecret = "old-auth-credential-fixture";
const fake = {
  model: "fixture-model-credential",
  mcp: '{"Authorization":"Bearer fixture-mcp-credential"}',
  webhook: "fixture-webhook-secret",
};
const purposes = {
  model: "model-credentials",
  mcp: "mcp-credentials",
  webhook: "webhook-credentials",
};

async function credentialsFixture(app: Awaited<ReturnType<typeof harness>>) {
  const owner = await login(app.url);
  const workspaceId = owner.workspace.id;
  const [workspace] = await app.db.select().from(workspaces).where(eq(workspaces.id, workspaceId));
  const ownerId = workspace!.ownerId;
  const bot = await owner.client.bots.create({
    workspaceId,
    name: "Archive Bot",
    rolePrompt: "Keep this instruction. Authorization: Bearer secret-role-fixture",
    defaultExecutor: "mock",
  });
  const ids = { model: Bun.randomUUIDv7(), mcp: Bun.randomUUIDv7(), webhook: Bun.randomUUIDv7() };
  const scope = {
    model: ownerId + ":" + ids.model,
    mcp: ownerId + ":" + ids.mcp,
    webhook: workspaceId + ":" + ids.webhook,
  };
  const previous = {
    model: credentialsVault(fixtureSecret, purposes.model).seal(fake.model, scope.model),
    mcp: credentialsVault(legacySecret, purposes.mcp).seal(fake.mcp, scope.mcp),
    webhook: credentialsVault(fixtureSecret, purposes.webhook).seal(fake.webhook, scope.webhook),
  };
  await app.db.insert(providerCredentials).values({
    id: ids.model,
    ownerId,
    provider: "openai_compatible",
    label: "provider",
    encryptedApiKey: previous.model,
    keyHint: "hidden",
    inputCentsPerMillion: 0,
    outputCentsPerMillion: 0,
  });
  await app.db.insert(mcpServers).values({
    id: ids.mcp,
    ownerId,
    name: "mcp",
    endpointUrl: "https://example.test/mcp",
    transport: "streamable_http",
    availability: "all_workspaces",
    encryptedHeaders: previous.mcp,
  });
  await app.db.insert(webhookTriggers).values({
    id: ids.webhook,
    workspaceId,
    botId: bot.id,
    provider: "generic",
    encryptedSecret: previous.webhook,
    secretHint: "hidden",
    eventFilter: { events: [] },
    promptTemplate: "fixture",
  });
  return { owner, workspaceId, bot, ids, scope, previous };
}

test("export redacts free text, streams authorized scope, rejects runner credentials and consumes browser consent once", async () => {
  const app = await harness();
  try {
    const { owner, workspaceId, bot, previous } = await credentialsFixture(app);
    const stranger = await login(app.url);
    await stranger.client.memories.create({
      workspaceId: stranger.workspace.id,
      scope: "workspace",
      content: "FORBIDDEN STRANGER TEXT",
    });
    const registration = await owner.client.runners.register({ workspaceId, name: "Runner only" });
    const prose =
      "Keep useful text. sk-fixture_secret_123\n-----BEGIN PRIVATE KEY-----\nprivate_secret_material\n-----END PRIVATE KEY-----";
    await app.db.insert(messages).values(
      Array.from({ length: 102 }, (_, i) => ({
        botId: bot.id,
        role: "user" as const,
        kind: "text" as const,
        content: i === 101 ? prose : "Archive row " + i,
      })),
    );
    await owner.client.memories.create({
      workspaceId,
      scope: "workspace",
      content: "Keep this memory. api_key = personal-fixture-key",
    });
    await owner.client.skills.create({
      workspaceId,
      name: "Reference",
      instructions: "Keep the skill. " + registration.runnerToken,
    });
    const project = await owner.client.projects.create({
      workspaceId,
      name: "Prompt fixture",
      repoUrl: "https://example.test/export-prompt.git",
      defaultBranch: "main",
    });
    const draftText = "Private draft fixture omitted from export";
    const { ref } = await owner.client.projects.createPromptLink({
      projectId: project.id,
      text: draftText,
    });
    const download = new URL("/api/workspaces/" + workspaceId + "/export", app.url);
    expect(
      (await fetch(download, { headers: { authorization: "Bearer " + registration.runnerToken } }))
        .status,
    ).toBe(401);
    expect((await fetch(download, { headers: { cookie: stranger.cookie } })).status).toBe(404);
    const web = await fetch(download, { headers: { cookie: owner.cookie } });
    expect(web.headers.get("cache-control")).toContain("no-store");
    expect(web.headers.get("content-disposition")).toContain(workspaceId + ".json");
    const raw = await web.text();
    const archive = JSON.parse(raw);
    expect(archive.conversations).toHaveLength(102);
    expect(
      archive.conversations.find((row: { markdown: string }) =>
        row.markdown.startsWith("Keep useful text."),
      )?.markdown,
    ).toContain("[REDACTED]");
    expect(archive.memories[0].content).toContain("Keep this memory.");
    expect(archive.skills[0].instructions).toContain("Keep the skill.");
    expect(archive.manifest.disclosure).toContain("System credentials are excluded");
    expect(archive.usageCsv).toContain("created_at,provider,model");
    for (const secret of [
      ...Object.values(previous),
      ...Object.values(fake),
      registration.runnerToken,
      "secret-role-fixture",
      "sk-fixture_secret_123",
      "private_secret_material",
      "personal-fixture-key",
      "FORBIDDEN STRANGER TEXT",
      "provider_credentials",
      "runner_tokens",
      "encryptedHeaders",
      "encryptedSecret",
      "prompt_links",
      draftText,
      ref,
    ])
      expect(raw).not.toContain(secret);

    const request = await post(app.url, "/api/workspace-exports/request", { workspaceId });
    expect(request.status).toBe(201);
    const grant: {
      requestId: string;
      secret: string;
      confirmationCode: string;
      verificationUrl: string;
    } = await request.json();
    expect(grant.verificationUrl).not.toContain(grant.secret);
    const endpoint = "/api/workspace-exports/" + grant.requestId;
    const redeem = () => post(app.url, endpoint + "/redeem", { secret: grant.secret });
    expect((await redeem()).status).toBe(202);
    const anonymous = await fetch(new URL(endpoint + "/approve", app.url), { redirect: "manual" });
    expect(anonymous.headers.get("location")).toBe("/sign-in?backup=" + grant.requestId);
    function approve(cookie: string, origin = testOrigin, code = grant.confirmationCode) {
      return fetch(new URL(endpoint + "/approve", app.url), {
        method: "POST",
        headers: { cookie, origin, "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ code }).toString(),
      });
    }
    expect((await approve(stranger.cookie)).status).toBe(404);
    expect((await approve(owner.cookie, "https://different.example.test")).status).toBe(403);
    expect((await approve(owner.cookie, testOrigin, "000000000000")).status).toBe(404);
    expect((await approve(owner.cookie)).status).toBe(200);
    const results = await Promise.all([redeem(), redeem()]);
    expect(results.map((response) => response.status).sort()).toEqual([200, 404]);
    const permitted = results.find((response) => response.ok)!;
    expect((await permitted.json()).conversations).toHaveLength(102);
    expect((await redeem()).status).toBe(404);
  } finally {
    await app.close();
  }
});

test("credential rotation is atomic, supports legacy MCP encryption and preserves all three plaintexts", async () => {
  const app = await harness();
  try {
    const { ids, scope, previous } = await credentialsFixture(app);
    const read = async () => {
      const [[model], [mcp], [webhook]] = await Promise.all([
        app.db.select().from(providerCredentials).where(eq(providerCredentials.id, ids.model)),
        app.db.select().from(mcpServers).where(eq(mcpServers.id, ids.mcp)),
        app.db.select().from(webhookTriggers).where(eq(webhookTriggers.id, ids.webhook)),
      ]);
      return {
        model: model!.encryptedApiKey,
        mcp: mcp!.encryptedHeaders!,
        webhook: webhook!.encryptedSecret,
      };
    };
    await expect(
      rotateCredentials(app.db, fixtureSecret, nextSecret, "invalid-legacy-key"),
    ).rejects.toThrow();
    expect(await read()).toEqual(previous);
    expect(await rotateCredentials(app.db, fixtureSecret, nextSecret, legacySecret)).toEqual({
      providers: 1,
      mcpServers: 1,
      webhooks: 1,
    });
    const rotated = await read();
    for (const key of ["model", "mcp", "webhook"] as const) {
      expect(rotated[key]).not.toBe(previous[key]);
      expect(credentialsVault(nextSecret, purposes[key]).open(rotated[key], scope[key])).toBe(
        fake[key],
      );
    }
  } finally {
    await app.close();
  }
});
