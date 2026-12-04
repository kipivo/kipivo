import type { RpcInput } from "@kipivo/protocol";
import { ORPCError } from "@orpc/server";
import { and, asc, desc, eq, inArray, isNull, exists, or } from "drizzle-orm";
import { requireWorkspaceAccess, workspaceIdsWithAccess } from "../access";
import { ownedBot, type BotServices } from "./bots";
import { selectPromptKnowledge } from "@kipivo/agent-runtime/context-compiler";
import type { Db, Tx } from "@kipivo/db/factory";
import { bots, memories, messages, skills, skillWorkspaces, workspaces } from "@kipivo/db/schema";

function memoryDto({ createdAt, ...row }: typeof memories.$inferSelect) {
  return { ...row, createdAt: createdAt.toISOString() };
}

export function visibleMemories(workspaceId: string, botId?: string | null) {
  return and(
    eq(memories.workspaceId, workspaceId),
    botId !== undefined
      ? or(
          eq(memories.scope, "workspace"),
          botId ? and(eq(memories.scope, "bot"), eq(memories.botId, botId)) : undefined,
        )
      : undefined,
  );
}

async function requireBotInSpace(db: Db | Tx, userId: string, workspaceId: string, botId: string) {
  if ((await ownedBot(db, userId, botId)).workspaceId !== workspaceId)
    throw new ORPCError("NOT_FOUND");
}

export async function listMemories(
  db: Db,
  userId: string,
  { workspaceId, botId }: RpcInput["memories"]["list"],
) {
  await requireWorkspaceAccess(db, userId, workspaceId);
  if (botId) await requireBotInSpace(db, userId, workspaceId, botId);
  const rows = await db
    .select()
    .from(memories)
    .where(visibleMemories(workspaceId, botId))
    .orderBy(desc(memories.id));
  return rows.map(memoryDto);
}

export async function createMemory(
  { db, realtime }: BotServices,
  userId: string,
  input: RpcInput["memories"]["create"],
) {
  const { workspaceId, scope } = input;
  const botId = input.botId ?? null;
  if ((scope === "bot") !== (botId !== null)) throw new ORPCError("BAD_REQUEST");
  const result = await db.transaction(async (tx) => {
    await requireWorkspaceAccess(tx, userId, workspaceId, "maintainer", true);
    if (botId) await requireBotInSpace(tx, userId, workspaceId, botId);
    if (input.sourceMessageId) {
      const [source] = await tx
        .select({ id: messages.id })
        .from(messages)
        .innerJoin(bots, eq(messages.botId, bots.id))
        .where(
          and(
            eq(messages.id, input.sourceMessageId),
            eq(bots.workspaceId, workspaceId),
            botId ? eq(bots.id, botId) : undefined,
          ),
        );
      if (!source) throw new ORPCError("NOT_FOUND");
    }
    const [row] = await tx
      .insert(memories)
      .values({ ...input, botId })
      .returning();
    if (!row) throw new Error("Memory creation did not return a row");
    return row;
  });
  await realtime.changed(workspaceId);
  return memoryDto(result);
}

export async function removeMemory({ db, realtime }: BotServices, userId: string, id: string) {
  const [removed] = await db
    .delete(memories)
    .where(
      and(
        eq(memories.id, id),
        inArray(memories.workspaceId, workspaceIdsWithAccess(db, userId, "maintainer")),
      ),
    )
    .returning({ workspaceId: memories.workspaceId });
  if (!removed) throw new ORPCError("NOT_FOUND");
  await realtime.changed(removed.workspaceId);
}

// The anchor workspace supplies ownership for both existing and account-wide skills.
function visibleSkills(db: Db | Tx, userId: string, workspaceId: string) {
  return or(
    eq(skills.workspaceId, workspaceId),
    and(
      isNull(skills.createdByBotId),
      or(
        and(
          workspaces.isPersonal,
          eq(workspaces.ownerId, userId),
          eq(skills.availability, "all_workspaces"),
        ),
        exists(
          db
            .select({ id: skillWorkspaces.skillId })
            .from(skillWorkspaces)
            .where(
              and(
                eq(skillWorkspaces.skillId, skills.id),
                eq(skillWorkspaces.workspaceId, workspaceId),
              ),
            ),
        ),
      ),
    ),
  );
}

export async function listSkills(db: Db, userId: string, workspaceId: string) {
  const workspace = await requireWorkspaceAccess(db, userId, workspaceId);
  const rows = await db
    .select({ skill: skills })
    .from(skills)
    .innerJoin(workspaces, eq(workspaces.id, skills.workspaceId))
    .where(visibleSkills(db, workspace.ownerId, workspaceId))
    .orderBy(asc(skills.name));
  if (!rows.length) return [];
  const scopes = await db
    .select()
    .from(skillWorkspaces)
    .where(
      and(
        inArray(skillWorkspaces.workspaceId, workspaceIdsWithAccess(db, userId)),
        inArray(
          skillWorkspaces.skillId,
          rows.map(({ skill }) => skill.id),
        ),
      ),
    );
  return rows.map(({ skill }) => ({
    ...skill,
    workspaceIds: scopes
      .filter(({ skillId }) => skillId === skill.id)
      .map(({ workspaceId }) => workspaceId),
  }));
}

async function requireSkillScopes(
  tx: Tx,
  userId: string,
  workspaceId: string,
  botId: string | null | undefined,
  availability: "selected" | "all_workspaces",
  scope: string[],
) {
  const extra = [...new Set(scope)].filter((id) => id !== workspaceId);
  if (scope.length && availability === "all_workspaces") throw new ORPCError("BAD_REQUEST");
  if (botId && (extra.length || availability === "all_workspaces"))
    throw new ORPCError("BAD_REQUEST");
  for (const id of extra.sort()) await requireWorkspaceAccess(tx, userId, id, "maintainer", true);
  return extra;
}

export async function createSkill(
  { db, realtime }: BotServices,
  userId: string,
  { workspaceIds = [], availability = "selected", ...input }: RpcInput["skills"]["create"],
) {
  const { workspaceId, createdByBotId } = input;
  const result = await db.transaction(async (tx) => {
    const workspace = await requireWorkspaceAccess(tx, userId, workspaceId, "maintainer", true);
    if (availability === "all_workspaces" && !workspace.isPersonal)
      throw new ORPCError("FORBIDDEN");
    if (createdByBotId) await requireBotInSpace(tx, userId, workspaceId, createdByBotId);
    const scope = await requireSkillScopes(
      tx,
      userId,
      workspaceId,
      createdByBotId,
      availability,
      workspaceIds,
    );
    const [row] = await tx
      .insert(skills)
      .values({ ...input, availability })
      .onConflictDoNothing({
        target: [skills.workspaceId, skills.name],
      })
      .returning();
    if (!row) throw new ORPCError("CONFLICT");
    if (scope.length)
      await tx
        .insert(skillWorkspaces)
        .values(scope.map((workspaceId) => ({ skillId: row.id, workspaceId })));
    return { ...row, workspaceIds: scope };
  });
  await realtime.changed(workspaceId);
  return result;
}

export async function updateSkill(
  { db, realtime }: BotServices,
  userId: string,
  { skillId, availability, workspaceIds, ...fields }: RpcInput["skills"]["update"],
) {
  const result = await db
    .transaction(async (tx) => {
      const [existing] = await tx
        .select({ skill: skills })
        .from(skills)
        .innerJoin(workspaces, eq(workspaces.id, skills.workspaceId))
        .where(eq(skills.id, skillId))
        .for("update", { of: skills });
      if (!existing) throw new ORPCError("NOT_FOUND");
      const { skill } = existing;
      const workspace = await requireWorkspaceAccess(
        tx,
        userId,
        skill.workspaceId,
        "maintainer",
        true,
      );
      const mode = availability ?? skill.availability;
      if (mode === "all_workspaces" && !workspace.isPersonal) throw new ORPCError("FORBIDDEN");
      const previousScopes = await tx
        .select({ workspaceId: skillWorkspaces.workspaceId })
        .from(skillWorkspaces)
        .where(eq(skillWorkspaces.skillId, skillId));
      const scopes = await requireSkillScopes(
        tx,
        userId,
        skill.workspaceId,
        skill.createdByBotId,
        mode,
        workspaceIds ??
          (mode === "selected" ? previousScopes.map(({ workspaceId }) => workspaceId) : []),
      );
      const [row] = await tx
        .update(skills)
        .set({ ...fields, availability: mode })
        .where(eq(skills.id, skillId))
        .returning();
      if (!row) throw new ORPCError("NOT_FOUND");
      await tx.delete(skillWorkspaces).where(eq(skillWorkspaces.skillId, skillId));
      if (scopes.length)
        await tx
          .insert(skillWorkspaces)
          .values(scopes.map((workspaceId) => ({ skillId, workspaceId })));
      return { ...row, workspaceIds: scopes };
    })
    .catch((error) => {
      if (error?.errno === "23505" || error?.code === "23505") throw new ORPCError("CONFLICT");
      throw error;
    });
  await realtime.changed(result.workspaceId);
  return result;
}

export async function removeSkill({ db, realtime }: BotServices, userId: string, id: string) {
  const [removed] = await db
    .delete(skills)
    .where(
      and(
        eq(skills.id, id),
        inArray(skills.workspaceId, workspaceIdsWithAccess(db, userId, "maintainer")),
      ),
    )
    .returning({ workspaceId: skills.workspaceId });
  if (!removed) throw new ORPCError("NOT_FOUND");
  await realtime.changed(removed.workspaceId);
}

export async function promptKnowledge(tx: Tx, workspaceId: string, botId: string, query?: string) {
  const [workspace] = await tx
    .select({ ownerId: workspaces.ownerId })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId));
  if (!workspace) return "";
  const [references, workspaceSkills] = await Promise.all([
    tx
      .select({ content: memories.content, createdAt: memories.createdAt })
      .from(memories)
      .where(visibleMemories(workspaceId, botId))
      .orderBy(desc(memories.createdAt), desc(memories.id))
      .limit(48),
    tx
      .select({ id: skills.id, name: skills.name, instructions: skills.instructions })
      .from(skills)
      .innerJoin(workspaces, eq(workspaces.id, skills.workspaceId))
      .where(visibleSkills(tx, workspace.ownerId, workspaceId))
      .orderBy(desc(skills.id))
      .limit(32),
  ]);
  return selectPromptKnowledge({
    memories: references,
    skills: workspaceSkills.map(({ id, ...skill }) => ({
      ...skill,
      // Skills have no timestamp column. UUIDv7 stores milliseconds in its first 48 bits.
      createdAt: new Date(
        id[14] === "7" ? Number.parseInt(id.slice(0, 13).replace("-", ""), 16) : 0,
      ),
    })),
    query,
  });
}
