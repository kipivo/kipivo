import { and, eq, inArray } from "drizzle-orm";
import { exportBotTemplate, type RpcInput } from "@kipivo/protocol";
import { botDto, createBot, ownedBot, type BotServices } from "../bots/records";
import { listSkills } from "../bots/memory";
import { botTemplateSkills, bots, skills } from "../db/schema";

export async function templateForBot({ db }: BotServices, userId: string, botId: string) {
  const bot = await ownedBot(db, userId, botId);
  const associated = db
    .select({ id: botTemplateSkills.skillId })
    .from(botTemplateSkills)
    .where(eq(botTemplateSkills.botId, bot.id));
  const names = (await listSkills(db, userId, bot.workspaceId))
    .filter(({ createdByBotId }) => createdByBotId === botId)
    .map(({ name }) => name);
  const selected = await db
    .select({ name: skills.name })
    .from(skills)
    .where(inArray(skills.id, associated));
  return exportBotTemplate({
    ...bot,
    skills: [...new Set([...names, ...selected.map(({ name }) => name)])].slice(0, 64),
  });
}

export async function importTemplate(
  services: BotServices,
  userId: string,
  { workspaceId, template }: RpcInput["bots"]["importTemplate"],
) {
  const { name, rolePrompt, runtimeMode, defaultExecutor, approvalMode } = template;
  const desired = new Set(template.skills);
  const existing = desired.size ? await listSkills(services.db, userId, workspaceId) : [];
  const references = existing.filter(({ name }) => desired.has(name)).map(({ id }) => id);
  return createBot(
    services,
    userId,
    { workspaceId, name, rolePrompt, runtimeMode, defaultExecutor, approvalMode },
    references,
  );
}

export async function organizeBot(
  { db, realtime }: BotServices,
  userId: string,
  { botId, pinned, snoozedUntil }: RpcInput["bots"]["organize"],
) {
  const changed = await db.transaction(async (tx) => {
    const bot = await ownedBot(tx, userId, botId, true);
    if (pinned === undefined && snoozedUntil === undefined) return bot;
    const [updated] = await tx
      .update(bots)
      .set({
        pinnedAt: pinned === undefined ? undefined : pinned ? new Date() : null,
        snoozedUntil:
          snoozedUntil === undefined ? undefined : snoozedUntil ? new Date(snoozedUntil) : null,
      })
      .where(and(eq(bots.id, bot.id), eq(bots.workspaceId, bot.workspaceId)))
      .returning();
    return updated!;
  });
  await realtime.changed(changed.workspaceId);
  return botDto(changed);
}
