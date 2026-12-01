import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { workspaceInvitations } from "@kipivo/db/schema";
import { localFsStorage } from "../src/storage/adapter";
import { harness, login, testOrigin } from "./harness";

type App = Awaited<ReturnType<typeof harness>>;
type Actor = Awaited<ReturnType<typeof login>>;

async function invite(
  app: App,
  owner: Actor,
  recipient: Actor,
  workspaceId: string,
  role: "member" | "maintainer",
) {
  const response = await fetch(new URL("/api/auth/get-session", app.url), {
    headers: { cookie: recipient.cookie },
  });
  const { user } = (await response.json()) as { user: { id: string; email: string } };
  const invitation = await owner.client.workspaces.inviteMember({
    workspaceId,
    email: user.email.toUpperCase(),
    role,
  });
  return { ...user, token: new URL(invitation.url).pathname.split("/").at(-1)! };
}

test("personal spaces stay idempotent and primary ownership is transferred explicitly", async () => {
  const audit: string[] = [];
  const directory = await mkdtemp(join(tmpdir(), "kipivo-team-transfer-"));
  const app = await harness({
    storage: { adapter: localFsStorage(directory) },
    log: (record) => {
      if (record.category === "security_audit") audit.push(String(record.event));
    },
  });
  try {
    const [owner, other] = await Promise.all([login(app.url), login(app.url)]);
    const [team, emptyTeam] = await Promise.all([
      owner.client.workspaces.create({ name: "Engineering" }),
      owner.client.workspaces.create({ name: "Design" }),
    ]);
    expect(team.id).not.toBe(emptyTeam.id);
    const lists = await Promise.all(
      Array.from({ length: 4 }, () => owner.client.workspaces.list({})),
    );
    for (const list of lists) {
      expect(list.filter(({ isPersonal }) => isPersonal)).toEqual([owner.workspace]);
      expect(list.filter(({ role }) => role === "owner")).toHaveLength(3);
    }
    const { id: otherId, token } = await invite(app, owner, other, team.id, "maintainer");
    await other.client.workspaces.acceptInvitation({ token });
    const ownerId = team.primaryOwnerId!;
    await expect(
      owner.client.workspaces.removeMember({ workspaceId: team.id, userId: ownerId }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(
      owner.client.workspaces.updateMemberRole({
        workspaceId: team.id,
        userId: ownerId,
        role: "maintainer",
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(
      owner.client.workspaces.transferOwnership({ workspaceId: team.id, toUserId: otherId }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await owner.client.workspaces.updateMemberRole({
      workspaceId: team.id,
      userId: otherId,
      role: "owner",
    });
    await expect(
      other.client.workspaces.transferOwnership({ workspaceId: team.id, toUserId: ownerId }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(owner.client.account.delete({ confirm: "DELETE" })).rejects.toMatchObject({
      code: "CONFLICT",
      data: { code: "workspace_ownership_transfer_required" },
    });
    const upload = await fetch(new URL(`/api/files/${team.id}`, app.url), {
      method: "POST",
      body: "keep the team attachment",
      headers: {
        cookie: owner.cookie,
        origin: testOrigin,
        "x-kipivo-filename": "team.txt",
        "content-type": "text/plain",
      },
    });
    expect(upload.status).toBe(201);
    const { id: uploadedId } = (await upload.json()) as { id: string };
    await owner.client.workspaces.transferOwnership({ workspaceId: team.id, toUserId: otherId });
    await owner.client.account.delete({ confirm: "DELETE" });
    expect(await other.client.workspaces.list({})).toContainEqual({
      ...team,
      role: "owner",
      isPrimaryOwner: true,
      primaryOwnerId: otherId,
    });
    expect(await other.client.workspaces.listMembers({ workspaceId: team.id })).toMatchObject([
      { userId: otherId, role: "owner" },
    ]);
    const attachment = await fetch(new URL(`/api/files/${uploadedId}`, app.url), {
      headers: { cookie: other.cookie },
    });
    expect(await attachment.text()).toBe("keep the team attachment");
    expect(audit).toContain("workspace_ownership_transferred");
    await other.client.workspaces.delete({ workspaceId: team.id });
    expect(await other.client.workspaces.list({})).toEqual([other.workspace]);
  } finally {
    await app.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("invitations expire and match the recipient email, with one atomic acceptance", async () => {
  const app = await harness();
  try {
    const [owner, recipient, stranger] = await Promise.all([
      login(app.url),
      login(app.url),
      login(app.url),
    ]);
    const team = await owner.client.workspaces.create({ name: "Research" });
    const { token } = await invite(app, owner, recipient, team.id, "member");
    await expect(stranger.client.workspaces.acceptInvitation({ token })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    const candidates = await Promise.allSettled([
      recipient.client.workspaces.acceptInvitation({ token }),
      recipient.client.workspaces.acceptInvitation({ token }),
    ]);
    expect(candidates.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(candidates.find((result) => result.status === "rejected")).toMatchObject({
      reason: { code: "NOT_FOUND" },
    });
    const expired = await invite(app, owner, stranger, team.id, "member");
    await app.db
      .update(workspaceInvitations)
      .set({ expiresAt: new Date(0) })
      .where(eq(workspaceInvitations.email, expired.email));
    await expect(
      stranger.client.workspaces.acceptInvitation({ token: expired.token }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await stranger.client.workspaces.list({})).toEqual([stranger.workspace]);
  } finally {
    await app.close();
  }
});

test("team permissions cover mutations, file download, and an open SSE stream", async () => {
  const directory = await mkdtemp(join(tmpdir(), "kipivo-team-files-"));
  const app = await harness({ storage: { adapter: localFsStorage(directory) } });
  const abort = new AbortController();
  try {
    const [owner, maintainer, member, outsider] = await Promise.all([
      login(app.url),
      login(app.url),
      login(app.url),
      login(app.url),
    ]);
    const workspaceId = (await owner.client.workspaces.create({ name: "Product" })).id;
    const maintainerInvite = await invite(app, owner, maintainer, workspaceId, "maintainer");
    const memberInvite = await invite(app, owner, member, workspaceId, "member");
    await maintainer.client.workspaces.acceptInvitation({ token: maintainerInvite.token });
    await member.client.workspaces.acceptInvitation({ token: memberInvite.token });
    const project = {
      workspaceId,
      name: "Product",
      repoUrl: "https://example.test/repo.git",
      defaultBranch: "main",
    };
    const { runnerId } = await maintainer.client.runners.register({
      workspaceId,
      name: "Test runner",
    });
    const { id: projectId } = await maintainer.client.projects.create(project);
    await member.client.tasks.create({
      projectId,
      title: "Fixture",
      prompt: "Use the mock executor.",
    });
    await expect(member.client.projects.create(project)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(member.client.runners.revoke({ runnerId })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(
      member.client.settings.saveWorkspace({ workspaceId, dailySpendLimitCents: 20 }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      maintainer.client.settings.saveWorkspace({ workspaceId, dailySpendLimitCents: 20 }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(member.client.workspaces.delete({ workspaceId })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(
      maintainer.client.workspaces.removeMember({ workspaceId, userId: memberInvite.id }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    const upload = await fetch(new URL(`/api/files/${workspaceId}`, app.url), {
      method: "POST",
      headers: {
        cookie: owner.cookie,
        origin: testOrigin,
        "x-kipivo-filename": "team.txt",
        "content-type": "text/plain",
      },
      body: "team fixture",
    });
    expect(upload.status).toBe(201);
    const { id: fileId } = (await upload.json()) as { id: string };
    const download = (actor: Actor) =>
      fetch(new URL(`/api/files/${fileId}`, app.url), { headers: { cookie: actor.cookie } });
    expect(await (await download(member)).text()).toBe("team fixture");
    expect((await download(outsider)).status).toBe(404);

    const stream = (actor: Actor) =>
      fetch(new URL(`/sse?topic=workspace:${workspaceId}`, app.url), {
        headers: { cookie: actor.cookie },
        signal: abort.signal,
      });
    expect((await stream(outsider)).status).toBe(404);
    const subscription = await stream(member);
    expect(subscription.status).toBe(200);
    const reader = subscription.body!.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toBe(": connected\n\n");
    await owner.client.workspaces.removeMember({ workspaceId, userId: memberInvite.id });
    expect((await reader.read()).done).toBe(true);
    expect((await download(member)).status).toBe(404);
    await expect(member.client.projects.list({ workspaceId })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await maintainer.client.runners.revoke({ runnerId });
  } finally {
    abort.abort();
    await app.close();
    await rm(directory, { recursive: true, force: true });
  }
});
