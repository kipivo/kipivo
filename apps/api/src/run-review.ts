import { prompt, type RpcInput } from "@kipivo/protocol";
import { ORPCError } from "@orpc/server";
import { eq } from "drizzle-orm";
import { draftMemorySuggestion } from "./bots/memory-suggestions";
import type { Tx } from "@kipivo/db/factory";
import { projects, runners, runReviewComments, type runs } from "@kipivo/db/schema";

type Run = typeof runs.$inferSelect;
export type InlineComments = NonNullable<RpcInput["runs"]["reject"]["inlineComments"]>;

export async function writeRunFeedback(
  tx: Tx,
  runId: string,
  authorUserId: string,
  feedback: string | undefined,
  inlineComments: InlineComments = [],
) {
  const comments = inlineComments.map(({ filePath, body, ...range }) => ({
    runId,
    authorUserId,
    filePath: filePath.replaceAll("\0", ""),
    body: body.replaceAll("\0", ""),
    ...range,
  }));
  const entries = comments.map(
    ({ filePath, lineStart, lineEnd, side, body }) =>
      `${filePath.replaceAll("\r", "\\r").replaceAll("\n", "\\n")}:${lineStart}-${lineEnd} (${side})\n${body}`,
  );
  const combined = prompt.safeParse(
    [feedback?.replaceAll("\0", ""), ...entries].filter(Boolean).join("\n\n"),
  );
  if (!combined.success)
    throw new ORPCError("BAD_REQUEST", {
      message: "Review feedback must contain 1 to 32000 characters",
    });
  if (comments.length) await tx.insert(runReviewComments).values(comments);
  await draftMemorySuggestion(tx, runId, combined.data);
  return combined.data;
}

export async function projectMergeSettings(tx: Tx, run: Run, projectId: string) {
  const [project] = await tx
    .select({ strategy: projects.mergeStrategy })
    .from(projects)
    .where(eq(projects.id, projectId));
  if (!project) throw new ORPCError("NOT_FOUND");
  const { strategy } = project;
  if (strategy === "squash") return { strategy, supported: true };
  const [runner] = run.runnerId
    ? await tx
        .select({ capabilities: runners.capabilities })
        .from(runners)
        .where(eq(runners.id, run.runnerId))
    : [];
  return { strategy, supported: runner?.capabilities?.merge_strategies === true };
}

export async function requireMergeStrategy(tx: Tx, run: Run, projectId: string) {
  const { strategy, supported } = await projectMergeSettings(tx, run, projectId);
  if (!supported)
    throw new ORPCError("MERGE_STRATEGY_UNSUPPORTED", {
      status: 409,
      data: { code: "merge_strategy_unsupported" },
    });
  return strategy;
}
