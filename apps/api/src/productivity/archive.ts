import { and, asc, eq, gt, gte, inArray, isNotNull, isNull, or } from "drizzle-orm";
import { exportBotTemplate, redactExportText } from "@kipivo/protocol";
import type { Db } from "@kipivo/db/factory";
import {
  bots,
  memories,
  messages,
  skills,
  skillWorkspaces,
  usageLedger,
  workspaces,
} from "@kipivo/db/schema";
import { backupDisclosure } from "@kipivo/i18n/messages";

const pageSize = 100;
async function* pages<T extends { id: string }>(load: (cursor?: string) => PromiseLike<T[]>) {
  let cursor: string | undefined;
  for (;;) {
    const batch = await load(cursor);
    yield* batch;
    if (batch.length < pageSize) return;
    cursor = batch.at(-1)!.id;
  }
}
async function* array<T>(items: AsyncIterable<T>, serialize: (value: T) => unknown) {
  yield "[";
  let separator = "";
  for await (const item of items) {
    yield separator + JSON.stringify(serialize(item));
    separator = ",";
  }
  yield "]";
}

function csv(value: string | number) {
  if (typeof value === "number") return String(value);
  let field = redactExportText(value);
  if (/^[=+\-@\t\r]/.test(field)) field = "'" + field;
  return '"' + field.replaceAll('"', '""') + '"';
}

async function* archive(
  db: Db,
  workspace: Pick<typeof workspaces.$inferSelect, "id" | "ownerId" | "name">,
  locale: "en" | "zh",
) {
  const workspaceId = workspace.id;
  const ownBots = eq(bots.workspaceId, workspaceId);
  const skillSelected = db
    .select({ id: skillWorkspaces.skillId })
    .from(skillWorkspaces)
    .where(eq(skillWorkspaces.workspaceId, workspaceId));

  yield (
    '{"manifest":' +
    JSON.stringify({
      schemaVersion: 1,
      workspaceName: redactExportText(workspace.name),
      exportedAt: new Date().toISOString(),
      disclosure: backupDisclosure({}, { locale }),
    }) +
    ',"bots":'
  );
  const configs = pages((cursor) =>
    db
      .select({
        id: bots.id,
        name: bots.name,
        rolePrompt: bots.rolePrompt,
        runtimeMode: bots.runtimeMode,
        defaultExecutor: bots.defaultExecutor,
        approvalMode: bots.approvalMode,
      })
      .from(bots)
      .where(and(ownBots, cursor ? gt(bots.id, cursor) : undefined))
      .orderBy(asc(bots.id))
      .limit(pageSize),
  );
  yield* array(configs, ({ id, ...config }) => ({
    id,
    ...exportBotTemplate({ ...config, skills: [] }),
  }));

  yield ',"conversations":';
  const history = pages((cursor) =>
    db
      .select({
        id: messages.id,
        botId: messages.botId,
        role: messages.role,
        content: messages.content,
        createdAt: messages.createdAt,
      })
      .from(messages)
      .innerJoin(bots, eq(messages.botId, bots.id))
      .where(and(ownBots, cursor ? gt(messages.id, cursor) : undefined))
      .orderBy(asc(messages.id))
      .limit(pageSize),
  );
  yield* array(history, ({ content, ...entry }) => ({
    ...entry,
    markdown: redactExportText(content),
  }));

  yield ',"memories":';
  const memory = pages((cursor) =>
    db
      .select({
        id: memories.id,
        botId: memories.botId,
        scope: memories.scope,
        content: memories.content,
      })
      .from(memories)
      .where(
        and(eq(memories.workspaceId, workspaceId), cursor ? gt(memories.id, cursor) : undefined),
      )
      .orderBy(asc(memories.id))
      .limit(pageSize),
  );
  yield* array(memory, (entry) => ({ ...entry, content: redactExportText(entry.content) }));

  yield ',"skills":';
  const resources = pages((cursor) =>
    db
      .select({
        id: skills.id,
        name: skills.name,
        description: skills.description,
        instructions: skills.instructions,
      })
      .from(skills)
      .innerJoin(workspaces, eq(skills.workspaceId, workspaces.id))
      .where(
        and(
          or(
            eq(skills.workspaceId, workspaceId),
            and(
              isNull(skills.createdByBotId),
              or(
                and(
                  workspaces.isPersonal,
                  eq(workspaces.ownerId, workspace.ownerId),
                  eq(skills.availability, "all_workspaces"),
                ),
                inArray(skills.id, skillSelected),
              ),
            ),
          ),
          cursor ? gt(skills.id, cursor) : undefined,
        ),
      )
      .orderBy(asc(skills.id))
      .limit(pageSize),
  );
  yield* array(resources, (entry) => ({
    id: entry.id,
    name: redactExportText(entry.name),
    instructions: redactExportText(entry.instructions),
    description: entry.description === null ? null : redactExportText(entry.description),
  }));

  yield ',"usageCsv":"created_at,provider,model,input_tokens,output_tokens,estimated_microcents\\n';
  const recent = new Date(Date.now() - 30 * 86_400_000);
  for await (const row of pages((cursor) =>
    db
      .select({
        id: usageLedger.id,
        createdAt: usageLedger.createdAt,
        provider: usageLedger.provider,
        model: usageLedger.model,
        input: usageLedger.inputTokens,
        output: usageLedger.outputTokens,
        cost: usageLedger.estimatedMicrocents,
      })
      .from(usageLedger)
      .where(
        and(
          eq(usageLedger.userId, workspace.ownerId),
          eq(usageLedger.workspaceId, workspaceId),
          gte(usageLedger.createdAt, recent),
          isNotNull(usageLedger.settledAt),
          cursor ? gt(usageLedger.id, cursor) : undefined,
        ),
      )
      .orderBy(asc(usageLedger.id))
      .limit(pageSize),
  )) {
    const line =
      [row.createdAt.toISOString(), row.provider, row.model, row.input, row.output, row.cost]
        .map(csv)
        .join(",") + "\n";
    yield JSON.stringify(line).slice(1, -1);
  }
  yield '"}';
}

export function workspaceArchive(
  db: Db,
  workspace: Pick<typeof workspaces.$inferSelect, "id" | "ownerId" | "name">,
  locale: "en" | "zh",
) {
  const chunks = archive(db, workspace, locale);
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async pull(controller) {
      const step = await chunks.next();
      if (step.done) controller.close();
      else controller.enqueue(encoder.encode(step.value));
    },
    async cancel() {
      await chunks.return(undefined);
    },
  });
  return new Response(stream, {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": 'attachment; filename="kipivo-' + workspace.id + '.json"',
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
