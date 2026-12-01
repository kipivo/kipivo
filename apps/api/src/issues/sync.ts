import { parseChecks, type RunStatus } from "@kipivo/protocol";
import { and, asc, eq, lt } from "drizzle-orm";
import type { Db, Tx } from "@kipivo/db/factory";
import { artifacts, issueLinks, issueOutbox, runs, webhookTriggers } from "@kipivo/db/schema";
import { credentialsVault } from "../integrations/credentials";
import type { IntegrationTransport } from "../integrations/network";
import { log } from "../observability";
import { issueMarker } from "./events";
import { writeIssue } from "./issue-api";

async function linkedIssue(tx: Tx, taskId: string) {
  const [row] = await tx
    .select({ link: issueLinks, trigger: webhookTriggers })
    .from(issueLinks)
    .innerJoin(webhookTriggers, eq(webhookTriggers.id, issueLinks.triggerId))
    .where(and(eq(issueLinks.taskId, taskId), eq(issueLinks.syncStatus, "active")));
  if (row?.trigger.enabled) return row;
}

export async function pendingIssueTransition(tx: Tx, taskId: string) {
  const row = await linkedIssue(tx, taskId);
  if (row?.trigger.issues?.transition && row.trigger.issueRevision)
    return {
      provider: row.link.provider,
      target: row.trigger.issues.transition,
      revision: row.trigger.issueRevision,
    };
}

export async function queueIssueWrite(tx: Tx, run: typeof runs.$inferSelect, phase: RunStatus) {
  if (
    !["awaiting_review", "completed", "merged"].includes(phase) ||
    run.dispatchSource !== "webhook"
  )
    return;
  if (phase === "merged" && !run.issueTransitionRevision) return;
  const row = await linkedIssue(tx, run.taskId);
  const settings = row?.trigger.issues;
  const revision = row?.trigger.issueRevision;
  if (!row || !settings || !revision) return;
  if (
    phase === "merged"
      ? revision !== run.issueTransitionRevision || !settings.transition
      : !settings.commentEnabled
  )
    return;
  if (phase !== "awaiting_review" && phase !== "completed" && phase !== "merged") return;
  await tx
    .insert(issueOutbox)
    .values({ linkId: row.link.id, runId: run.id, phase, revision })
    .onConflictDoNothing();
}

export function createIssueSync(
  db: Db,
  secret: string,
  origin: string,
  transport?: IntegrationTransport,
) {
  const vault = credentialsVault(secret, "webhook-credentials");
  let inFlight: Promise<void> | undefined;
  async function deliver() {
    // A stopped process may have sent the request before persisting its result.
    // Leave the delivery for inspection instead of sending the same write twice.
    await db
      .update(issueOutbox)
      .set({ status: "uncertain" })
      .where(
        and(
          eq(issueOutbox.status, "sending"),
          lt(issueOutbox.updatedAt, new Date(Date.now() - 60_000)),
        ),
      );
    for (let count = 0; count < 20; count++) {
      const job = await db.transaction(async (tx) => {
        const [entry] = await tx
          .select()
          .from(issueOutbox)
          .where(eq(issueOutbox.status, "pending"))
          .orderBy(asc(issueOutbox.updatedAt), asc(issueOutbox.id))
          .limit(1)
          .for("update", { skipLocked: true });
        if (!entry) return;
        await tx
          .update(issueOutbox)
          .set({ status: "sending", updatedAt: new Date() })
          .where(eq(issueOutbox.id, entry.id));
        return entry;
      });
      if (!job) break;
      let status = "skipped";
      let linkId: string | undefined;
      try {
        const [row] = await db
          .select({ link: issueLinks, trigger: webhookTriggers, run: runs })
          .from(issueLinks)
          .innerJoin(webhookTriggers, eq(webhookTriggers.id, issueLinks.triggerId))
          .innerJoin(runs, and(eq(runs.id, job.runId), eq(runs.taskId, issueLinks.taskId)))
          .where(and(eq(issueLinks.id, job.linkId), eq(issueLinks.syncStatus, "active")));
        const { issueApiToken, issues, issueRevision, enabled } = row?.trigger ?? {};
        if (row && enabled && issueApiToken && issues && issueRevision === job.revision) {
          const credential = vault.open(
            issueApiToken,
            row.link.workspaceId + ":" + row.trigger.id + ":issue",
          );
          linkId = row.link.id;
          if (job.phase === "merged" && issues.transition && row.run.status === "merged") {
            status = await writeIssue(
              row.link,
              issues,
              credential,
              { transition: issues.transition },
              transport,
            );
          } else if (job.phase !== "merged" && issues.commentEnabled) {
            const [artifact] = await db
              .select({ text: artifacts.content, truncated: artifacts.truncated })
              .from(artifacts)
              .where(and(eq(artifacts.runId, job.runId), eq(artifacts.kind, "checks")));
            const checks = artifact && !artifact.truncated ? parseChecks(artifact.text) : null;
            const summary = checks
              ? ["passed", "failed", "timeout"]
                  .map(
                    (value) =>
                      `${checks.filter((check) => check.status === value).length} ${value}`,
                  )
                  .join(", ")
              : "unavailable";
            const { workspaceId, projectId, taskId } = row.link;
            const url = new URL(
              `/console/workspaces/${workspaceId}/projects/${projectId}/tasks/${taskId}/runs/${job.runId}`,
              origin,
            );
            const comment = `Kipivo Run: ${job.phase}\nChecks: ${summary}\n${url.href}\n<!-- ${issueMarker}${job.runId}:${job.phase} -->`;
            status = await writeIssue(row.link, issues, credential, { comment }, transport);
          }
        }
      } catch {
        status = "uncertain";
        log("warn", "issue_write_incomplete", { run_id: job.runId });
      }
      await db.transaction(async (tx) => {
        await tx
          .update(issueOutbox)
          .set({ status, updatedAt: new Date() })
          .where(eq(issueOutbox.id, job.id));
        if (linkId && (status === "conflict" || status === "uncertain"))
          await tx
            .update(issueLinks)
            .set({ syncStatus: status, updatedAt: new Date() })
            .where(eq(issueLinks.id, linkId));
      });
    }
  }
  return {
    flush() {
      return (inFlight ??= deliver().finally(() => {
        inFlight = undefined;
      }));
    },
  };
}
