import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { promptLinks, workspaceMembers } from "@kipivo/db/schema";
import { rotateCredentials } from "../src/integrations/rotate-credentials";
import { createPromptLinks, purgeExpiredPromptLinks } from "../src/prompt-links";
import { harness, login, post, rpc } from "./harness";

test("short links protect encrypted drafts and recheck access and expiry on every resolution", async () => {
  const logs: object[] = [];
  const settingsSecret = "draft-storage-fixture";
  const app = await harness({ settingsSecret, log: (record) => logs.push(record) });
  try {
    const [owner, member] = await Promise.all([login(app.url), login(app.url)]);
    const { id: workspaceId } = await owner.client.workspaces.create({ name: "Prompt fixtures" });
    const { id: projectId } = await owner.client.projects.create({
      workspaceId,
      name: "Prompt fixtures",
      repoUrl: "https://example.test/prompt-fixtures.git",
      defaultBranch: "main",
    });
    const text = "测".repeat(32_000);
    const input = { projectId, text };
    await expect(rpc(app.url).projects.createPromptLink(input)).rejects.toMatchObject({
      status: 401,
    });
    await expect(member.client.projects.createPromptLink(input)).rejects.toMatchObject({
      status: 404,
    });
    await expect(
      owner.client.projects.createPromptLink({ projectId, text: text + "测" }),
    ).rejects.toMatchObject({ status: 400 });

    const start = Date.now();
    const { ref } = await owner.client.projects.createPromptLink(input);
    const [row] = await app.db.select().from(promptLinks);
    expect(row).toMatchObject({
      workspaceId,
      projectId,
      createdByUserId: owner.workspace.primaryOwnerId,
      refHash: createHash("sha256").update(ref).digest("hex"),
    });
    expect(row!.expiresAt.getTime()).toBeGreaterThanOrEqual(start + 7 * 86_400_000);
    expect(JSON.stringify(row)).not.toContain(ref);
    expect(row!.encryptedText).not.toContain("测");
    await expect(member.client.projects.resolvePromptLink({ ref })).rejects.toMatchObject({
      status: 404,
    });
    await expect(
      owner.client.projects.resolvePromptLink({ ref: "a".repeat(43) }),
    ).rejects.toMatchObject({ status: 404 });

    const userId = member.workspace.primaryOwnerId!;
    await app.db.insert(workspaceMembers).values({ workspaceId, userId, role: "member" });
    const response = await post(
      app.url,
      "/rpc/projects/resolvePromptLink",
      { json: { ref } },
      { cookie: member.cookie },
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ json: { workspaceId, projectId, text } });
    await owner.client.workspaces.removeMember({ workspaceId, userId });
    await expect(member.client.projects.resolvePromptLink({ ref })).rejects.toMatchObject({
      status: 404,
    });

    await app.db
      .update(promptLinks)
      .set({ expiresAt: new Date(0) })
      .where(eq(promptLinks.refHash, row!.refHash));
    await expect(owner.client.projects.resolvePromptLink({ ref })).rejects.toMatchObject({
      status: 404,
    });
    await purgeExpiredPromptLinks(app.db, new Date());
    expect(await app.db.select().from(promptLinks)).toHaveLength(0);
    expect(await owner.client.tasks.list({ projectId })).toHaveLength(0);

    const latest = await owner.client.projects.createPromptLink(input);
    await rotateCredentials(app.db, settingsSecret, "rotated-draft-fixture");
    expect(
      await createPromptLinks(app.db, "rotated-draft-fixture").resolve(
        owner.workspace.primaryOwnerId!,
        latest.ref,
      ),
    ).toEqual({ workspaceId, projectId, text });
    expect(JSON.stringify(logs)).not.toContain("测");
    expect(JSON.stringify(logs)).not.toContain(ref);
    await owner.client.workspaces.delete({ workspaceId });
    expect(await app.db.select().from(promptLinks)).toHaveLength(0);
  } finally {
    await app.close();
  }
});

test("short-link writes are limited while authenticated resolution stays available", async () => {
  const app = await harness({ rateLimits: { rpc: 2 } });
  try {
    const owner = await login(app.url);
    const { id: projectId } = await owner.client.projects.create({
      workspaceId: owner.workspace.id,
      name: "Rate limit fixture",
      repoUrl: "https://example.test/rate-limit.git",
      defaultBranch: "main",
    });
    const input = { projectId, text: "Draft" };
    const { ref } = await owner.client.projects.createPromptLink(input);
    const limited = await post(
      app.url,
      "/rpc/projects/createPromptLink",
      { json: input },
      { cookie: owner.cookie },
    );
    expect(limited.status).toBe(429);
    expect(await owner.client.projects.resolvePromptLink({ ref })).toMatchObject({ text: "Draft" });
  } finally {
    await app.close();
  }
});
