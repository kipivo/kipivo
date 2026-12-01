import {
  supportsRunFlow,
  supportsRunInput,
  type RunFlowMode,
  type RunInputKind,
} from "@kipivo/protocol";
import { ORPCError } from "@orpc/server";
import { and, eq, isNotNull, sql } from "drizzle-orm";
import { ownedRun } from "../access";
import type { Db, Tx } from "@kipivo/db/factory";
import { bindings, runners, runInputs, sandboxComputers } from "@kipivo/db/schema";

export async function requireRunFlow(
  tx: Tx,
  input: {
    projectId: string;
    executor: string;
    flowMode?: RunFlowMode;
    profile?: string;
    preferredRunnerId?: string | null;
    sandboxComputerId?: string | null;
  },
) {
  if ((!input.flowMode || input.flowMode === "run") && !input.profile) return;
  const available = await tx
    .select({ caps: runners.capabilities })
    .from(bindings)
    .innerJoin(runners, eq(runners.id, bindings.runnerId))
    .where(
      and(
        eq(bindings.projectId, input.projectId),
        isNotNull(runners.connectionId),
        input.sandboxComputerId
          ? eq(
              runners.id,
              tx
                .select({ id: sandboxComputers.runnerId })
                .from(sandboxComputers)
                .where(eq(sandboxComputers.id, input.sandboxComputerId)),
            )
          : and(
              eq(runners.kind, "local"),
              input.preferredRunnerId ? eq(runners.id, input.preferredRunnerId) : undefined,
            ),
      ),
    );
  if (
    !available.some(
      ({ caps }) =>
        supportsRunFlow(caps, input.executor, input.flowMode) &&
        (!input.profile || caps?.executor_profiles?.[input.executor]?.includes(input.profile)),
    )
  )
    throw new ORPCError("CONFLICT", { message: "Unsupported run flow" });
}

export function submitRunInput(
  db: Db,
  userId: string,
  kind: RunInputKind,
  input: {
    runId: string;
    message: string;
  },
) {
  return db.transaction(async (tx) => {
    const { run } = await ownedRun(tx, userId, input.runId, true);
    if (run.status !== "running" || !run.runnerId)
      throw new ORPCError("INVALID_RUN_TRANSITION", {
        status: 409,
        data: { code: "invalid_run_transition" },
      });
    const [runner] = await tx
      .select({ caps: runners.capabilities })
      .from(runners)
      .where(eq(runners.id, run.runnerId));
    if (!supportsRunInput(runner?.caps, run.executor, kind))
      throw new ORPCError("CONFLICT", { message: "Unsupported run input" });
    const [pending] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(runInputs)
      .where(eq(runInputs.runId, run.id));
    if ((pending?.count ?? 0) >= 128) throw new ORPCError("TOO_MANY_REQUESTS");
    const [recorded] = await tx
      .insert(runInputs)
      .values({ runId: run.id, authorUserId: userId, kind, message: input.message })
      .returning({ id: runInputs.id });
    if (!recorded) throw new Error("Run input creation did not return a row");
    return { inputId: recorded.id, runnerId: run.runnerId };
  });
}
