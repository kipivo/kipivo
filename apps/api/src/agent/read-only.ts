import { eq } from "drizzle-orm";
import type { Db } from "@kipivo/db/factory";
import { workspaces } from "@kipivo/db/schema";
import type { accountSettings } from "../settings/account";
import { permitsBackgroundRun, spendingMeter } from "./limits";
import { providerRuntime } from "./index";
import type { BotRuntime } from "@kipivo/agent-runtime";

export type ReadOnlyAnalysis = (input: {
  workspaceId: string;
  botId?: string;
  systemPrompt: string;
  prompt: string;
  timeoutMs: number;
}) => Promise<string | undefined>;

export function createReadOnlyAnalysis(
  db: Db,
  shutdown: AbortSignal,
  runtime?: BotRuntime,
  settings?: ReturnType<typeof accountSettings>,
): ReadOnlyAnalysis {
  return async ({ workspaceId, botId, systemPrompt, prompt, timeoutMs }) => {
    if (shutdown.aborted || (!runtime && !settings)) return;
    const [workspace] = await db
      .select({ userId: workspaces.ownerId })
      .from(workspaces)
      .where(eq(workspaces.id, workspaceId));
    if (!workspace || !(await permitsBackgroundRun(db, workspaceId))) return;
    const config = await settings?.runtimeConfig(workspace.userId, workspaceId);
    const active = config ? providerRuntime({ ...config, pinned: true, rates: config }) : runtime;
    if (!active || shutdown.aborted) return;
    const signal = AbortSignal.any([shutdown, AbortSignal.timeout(timeoutMs)]);
    const aborted = Promise.withResolvers<undefined>();
    const abort = () => aborted.resolve(undefined);
    signal.addEventListener("abort", abort, { once: true });
    try {
      const turn = active.start(
        { turnId: Bun.randomUUIDv7(), systemPrompt, prompt, history: [], signal, readOnly: true },
        {
          onEvent: () => {},
          workspaceContext: async () => "",
          dispatchRun: async () => ({ status: "rejected" }),
          reserveUsage: spendingMeter(
            db,
            { ...workspace, workspaceId, botId },
            config ? "byok" : "hosted",
          ),
        },
      );
      const result = await Promise.race([turn.result, aborted.promise]);
      return signal.aborted ? undefined : result?.text;
    } catch {
      // A failed or unavailable review model must not affect approval or feedback draft creation.
      return undefined;
    } finally {
      signal.removeEventListener("abort", abort);
    }
  };
}
