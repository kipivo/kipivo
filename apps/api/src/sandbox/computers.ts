import { renewBeforeMs, type SandboxMeter } from "../billing/sandbox-meter";
import { log } from "../observability";
import { ORPCError } from "@orpc/server";
import { and, asc, eq, inArray, isNull, lte, sql } from "drizzle-orm";
import { requireWorkspaceAccess } from "../access";
import { ownedBot } from "../bots/bots";
import type { Db, Tx } from "@kipivo/db/factory";
import {
  bindings,
  bots,
  projects,
  runnerTokens,
  runners,
  runs,
  sandboxBillingLeases,
  sandboxComputers,
  sandboxRemovals,
  tasks,
} from "@kipivo/db/schema";
import type { SandboxProvider } from "./provider";

const busyStatuses = ["queued", "dispatching", "running", "cancelling", "merging"] as const;
const readyStatuses = ["queued", "merging"] as const;
const maintenanceBatch = 16;
const defaultIdleMs = 15 * 60_000;

type Computer = typeof sandboxComputers.$inferSelect;
type Scope = Computer["scope"];

export interface ComputerServiceOptions {
  provider: SandboxProvider<Computer["provider"]>;
  controlPlaneUrl: string | (() => string);
  registrationSecret: string;
  idleMs?: number;
  meter?: SandboxMeter;
  onRunnerReady?: (runnerId: string) => void | Promise<void>;
  onError?: (error: unknown) => void;
}

export type ComputerService = ReturnType<typeof createComputerService>;

function namespace(id: string) {
  return `kipivo:sandbox-computer:${id}`;
}

/** Serialize work insertion/merge, provisioning and suspension across control-plane instances. */
export async function lockComputer(tx: Tx, computerId: string) {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${namespace(computerId)}, 0))`,
  );
}

async function tryLock(tx: Tx, key: string) {
  const [row] = await tx.execute<{ acquired: boolean }>(
    sql`select pg_try_advisory_xact_lock(hashtextextended(${namespace(key)}, 0)) as acquired`,
  );
  return row?.acquired === true;
}

async function touchComputer(tx: Tx, computerId: string, now = new Date()) {
  await tx
    .update(sandboxComputers)
    .set({ lastActiveAt: now })
    .where(eq(sandboxComputers.id, computerId));
}

function computerDto({
  id,
  workspaceId,
  botId,
  scope,
  name,
  provider,
  state,
  lastActiveAt,
}: Computer) {
  return {
    id,
    workspaceId,
    botId,
    scope,
    name,
    provider,
    state,
    lastActiveAt: lastActiveAt?.toISOString() ?? null,
  };
}

export function createComputerService(db: Db, options: ComputerServiceOptions) {
  const { provider, meter } = options;
  if (provider.kind === "fly" && !meter) throw new Error("Fly Sandbox billing is required");
  const idleMs = options.idleMs ?? defaultIdleMs;
  if (!Number.isSafeInteger(idleMs) || idleMs < 1) throw new Error("Invalid Computer idle timeout");
  if (options.registrationSecret.length < 32)
    throw new Error("Sandbox registration secret is too short");
  const report = options.onError ?? (() => log("error", "sandbox_maintenance_failed"));

  // A stable, domain-separated credential permits retry after losing the Docker command response
  // without storing plaintext credentials in the database or rekeying a running Runner.
  function runnerToken(computer: Pick<Computer, "id" | "runnerId" | "workspaceId">) {
    const digest = new Bun.CryptoHasher("sha256", options.registrationSecret)
      .update(
        `kipivo:sandbox-runner:v1:${computer.workspaceId}:${computer.id}:${computer.runnerId}`,
      )
      .digest("base64url");
    return `kr_${digest}`;
  }

  async function allocate(tx: Tx, workspaceId: string, scope: Scope, botId: string | null) {
    await lockComputer(tx, `allocate:${scope}:${botId ?? workspaceId}`);
    const [existing] = await tx
      .select()
      .from(sandboxComputers)
      .where(
        and(
          eq(sandboxComputers.workspaceId, workspaceId),
          eq(sandboxComputers.scope, scope),
          botId ? eq(sandboxComputers.botId, botId) : isNull(sandboxComputers.botId),
        ),
      );
    if (existing) return existing;

    const name = scope === "team" ? "Team Computer" : "Private Computer";
    const [runner] = await tx
      .insert(runners)
      .values({ workspaceId, name, kind: "sandbox" })
      .returning({ id: runners.id });
    if (!runner) throw new Error("Sandbox Runner registration did not return an ID");
    const [computer] = await tx
      .insert(sandboxComputers)
      .values({
        workspaceId,
        botId,
        runnerId: runner.id,
        scope,
        name,
        provider: provider.kind,
        state: "suspended",
      })
      .returning();
    if (!computer) throw new Error("Sandbox Computer registration did not return an ID");
    const token = runnerToken(computer);
    await tx.insert(runnerTokens).values({
      runnerId: runner.id,
      tokenHash: new Bun.CryptoHasher("sha256").update(token).digest("hex"),
      tokenPrefix: token.slice(0, 12),
    });
    return computer;
  }

  async function getComputer(tx: Tx, computerId: string) {
    const [computer] = await tx
      .select()
      .from(sandboxComputers)
      .where(eq(sandboxComputers.id, computerId));
    if (computer && computer.provider !== provider.kind)
      throw new Error("Unsupported sandbox Computer provider");
    return computer;
  }

  function setState(tx: Tx, computerId: string, state: Computer["state"], active = false) {
    const updatedAt = new Date();
    return tx
      .update(sandboxComputers)
      .set({
        state,
        updatedAt,
        ...(active ? { lastActiveAt: updatedAt } : {}),
      })
      .where(eq(sandboxComputers.id, computerId));
  }

  async function ensureForRun(runId: string) {
    const [target] = await db
      .select({ computerId: runs.sandboxComputerId })
      .from(runs)
      .where(eq(runs.id, runId));
    if (!target?.computerId) return;
    const computerId = target.computerId;
    const result = await db.transaction(async (tx) => {
      await lockComputer(tx, computerId);
      const computer = await getComputer(tx, computerId);
      if (!computer) return;
      const [row] = await tx
        .select({ project: projects, botId: runs.botId })
        .from(runs)
        .innerJoin(tasks, eq(tasks.id, runs.taskId))
        .innerJoin(projects, eq(projects.id, tasks.projectId))
        .where(
          and(
            eq(runs.id, runId),
            eq(runs.sandboxComputerId, computerId),
            eq(projects.workspaceId, computer.workspaceId),
            inArray(runs.status, readyStatuses),
          ),
        );
      if (!row || (computer.scope === "private" && row.botId !== computer.botId)) return;
      if (computer.state !== "running") await setState(tx, computerId, "starting");
      try {
        const controlPlaneUrl =
          typeof options.controlPlaneUrl === "string"
            ? options.controlPlaneUrl
            : options.controlPlaneUrl();
        const leaseUntil = await meter?.start(computer);
        await provider.start(computer, {
          controlPlaneUrl,
          runnerToken: runnerToken(computer),
          leaseUntil,
        });
      } catch (error) {
        await setState(tx, computerId, "failed", true);
        return { error };
      }
      await setState(tx, computerId, "running", true);
      const { id: projectId, kind, repoUrl, defaultBranch } = row.project;
      if (kind !== "git" || !repoUrl || !defaultBranch) {
        return { error: new Error("Cloud sandbox requires a Git repository project") };
      }
      let localPath: string;
      try {
        localPath = await provider.prepare(computer, { id: projectId, repoUrl, defaultBranch });
      } catch (error) {
        return { error };
      }
      await tx
        .insert(bindings)
        .values({ runnerId: computer.runnerId, projectId, localPath })
        .onConflictDoUpdate({
          target: [bindings.runnerId, bindings.projectId],
          set: { localPath },
        });
      return { runnerId: computer.runnerId };
    });
    if (result && "error" in result) throw result.error;
    if (result?.runnerId) await options.onRunnerReady?.(result.runnerId);
    return result?.runnerId;
  }

  async function maintenance<T>(name: string, operation: (tx: Tx) => Promise<T>) {
    return db.transaction(async (tx) => {
      if (await tryLock(tx, `maintenance:${name}`)) return await operation(tx);
    });
  }

  async function ensureQueued() {
    return maintenance("pending", async (tx) => {
      const pending = tx
        .selectDistinctOn([runs.sandboxComputerId, tasks.projectId], {
          runId: runs.id,
          computerId: runs.sandboxComputerId,
          createdAt: runs.createdAt,
        })
        .from(runs)
        .innerJoin(tasks, eq(tasks.id, runs.taskId))
        .where(and(sql`${runs.sandboxComputerId} is not null`, inArray(runs.status, readyStatuses)))
        .orderBy(runs.sandboxComputerId, tasks.projectId, runs.createdAt, runs.id)
        .as("pending");
      const rows = await tx
        .select({ runId: pending.runId })
        .from(pending)
        .innerJoin(sandboxComputers, eq(sandboxComputers.id, pending.computerId))
        .orderBy(asc(sandboxComputers.updatedAt), asc(pending.createdAt), asc(pending.runId))
        .limit(maintenanceBatch);
      for (const { runId } of rows) await ensureForRun(runId).catch(report);
    });
  }

  function hasWork(id: string | typeof sandboxComputers.id) {
    return sql`exists (
      select 1 from ${runs} where ${runs.sandboxComputerId} = ${id}
      and ${inArray(runs.status, busyStatuses)}
    )`;
  }

  async function suspendIdle(now = new Date()) {
    const cutoff = new Date(now.getTime() - idleMs);
    return (
      (await maintenance("idle", async (tx) => {
        const candidates = await tx
          .select({ id: sandboxComputers.id })
          .from(sandboxComputers)
          .where(
            and(
              eq(sandboxComputers.provider, provider.kind),
              inArray(sandboxComputers.state, ["running", "failed", "starting"]),
              lte(sandboxComputers.lastActiveAt, cutoff),
              sql`not ${hasWork(sandboxComputers.id)}`,
            ),
          )
          .orderBy(asc(sandboxComputers.lastActiveAt), asc(sandboxComputers.id))
          .limit(maintenanceBatch);
        let stopped = 0;
        for (const { id } of candidates) {
          const suspended = await db
            .transaction(async (computerTx) => {
              if (!(await tryLock(computerTx, id))) return false;
              const computer = await getComputer(computerTx, id);
              if (
                !computer ||
                computer.state === "suspended" ||
                !computer.lastActiveAt ||
                computer.lastActiveAt > cutoff
              )
                return false;
              const [work] = await computerTx.execute<{ active: boolean }>(
                sql`select ${hasWork(id)} as active`,
              );
              if (work?.active) return false;
              if (!(await provider.suspend(computer))) return false;
              await meter?.stop(computer);
              await setState(computerTx, id, "suspended");
              return true;
            })
            .catch((error) => {
              report(error);
              return false;
            });
          if (suspended) stopped++;
        }
        return stopped;
      })) ?? 0
    );
  }

  async function maintainHosted(now = new Date()) {
    if (!meter || !provider.renew || !provider.stop) return;
    const renew = provider.renew;
    const stop = provider.stop;
    await maintenance("billing", async (tx) => {
      const due = await tx
        .select({ id: sandboxComputers.id })
        .from(sandboxBillingLeases)
        .innerJoin(sandboxComputers, eq(sandboxComputers.id, sandboxBillingLeases.computerId))
        .where(
          and(
            eq(sandboxComputers.provider, provider.kind),
            lte(sandboxBillingLeases.expiresAt, new Date(now.getTime() + renewBeforeMs)),
          ),
        )
        .orderBy(asc(sandboxBillingLeases.expiresAt))
        .limit(maintenanceBatch);

      for (const { id } of due) {
        await db
          .transaction(async (computerTx) => {
            if (!(await tryLock(computerTx, id))) return;
            const computer = await getComputer(computerTx, id);
            if (!computer) return;
            const [lease] = await computerTx
              .select()
              .from(sandboxBillingLeases)
              .where(eq(sandboxBillingLeases.computerId, id));
            if (!lease || lease.expiresAt.getTime() > Date.now() + renewBeforeMs) return;
            if (computer.state === "running" && lease.expiresAt > new Date()) {
              try {
                await renew(computer, await meter.start(computer));
                return;
              } catch (error) {
                report(error);
              }
            }
            await stop(computer);
            await meter.stop(computer);
            await setState(computerTx, id, "suspended");
          })
          .catch(report);
      }
    });
  }

  async function removeDeleted(now = new Date()) {
    if (!provider.destroy) return;
    const destroy = provider.destroy;
    await maintenance("remove", async (tx) => {
      const due = await tx
        .select()
        .from(sandboxRemovals)
        .where(and(eq(sandboxRemovals.provider, provider.kind), lte(sandboxRemovals.retryAt, now)))
        .orderBy(asc(sandboxRemovals.retryAt))
        .limit(maintenanceBatch);
      for (const machine of due) {
        if (!(await tryLock(tx, machine.id))) continue;
        try {
          await destroy(machine);
          await tx.delete(sandboxRemovals).where(eq(sandboxRemovals.id, machine.id));
        } catch (error) {
          report(error);
          await tx
            .update(sandboxRemovals)
            .set({ retryAt: new Date(Date.now() + 60_000) })
            .where(eq(sandboxRemovals.id, machine.id));
        }
      }
    });
  }

  return {
    async list(userId: string, { workspaceId }: { workspaceId: string }) {
      await requireWorkspaceAccess(db, userId, workspaceId);
      const rows = await db
        .select()
        .from(sandboxComputers)
        .where(eq(sandboxComputers.workspaceId, workspaceId))
        .orderBy(asc(sandboxComputers.scope), asc(sandboxComputers.id));
      return rows.map(computerDto);
    },
    async configure(userId: string, { botId, scope }: { botId: string; scope: "local" | Scope }) {
      return db.transaction(async (tx) => {
        const bot = await ownedBot(tx, userId, botId, true, "maintainer");
        const computer =
          scope === "local"
            ? null
            : await allocate(tx, bot.workspaceId, scope, scope === "private" ? bot.id : null);
        await tx
          .update(bots)
          .set({ sandboxComputerId: computer?.id ?? null })
          .where(eq(bots.id, bot.id));
        return computer ? computerDto(computer) : null;
      });
    },
    ensureForRun,
    ensureQueued,
    suspendIdle,
    maintainHosted,
    removeDeleted,
    async browser(computerId: string, request: unknown, existingTransaction?: Tx) {
      const send = async (tx: Tx) => {
        await lockComputer(tx, computerId);
        const computer = await getComputer(tx, computerId);
        if (computer?.state !== "running") throw new ORPCError("CONFLICT");
        const result = await provider.browser(computer, request);
        await touchComputer(tx, computerId);
        return result;
      };
      return existingTransaction ? send(existingTransaction) : db.transaction(send);
    },
  };
}
