import type { Db, Tx } from "@kipivo/db/factory";
import { usageLedger } from "@kipivo/db/schema";
import { checkEntitlement } from "./entitlements";

export async function uploadEntitlement(
  db: Db,
  workspaceId: string,
  hardLimit: number,
  existingExpiry?: Date,
) {
  const plan = await checkEntitlement(db, workspaceId, "upload", 0);
  if (!plan) return { limit: hardLimit, expiresAt: existingExpiry, metered: false };
  const expiresAt = new Date(Date.now() + plan.retentionDays * 86_400_000);
  return {
    limit: Math.min(hardLimit, plan.maxFileBytes),
    expiresAt: existingExpiry && existingExpiry < expiresAt ? existingExpiry : expiresAt,
    metered: true,
  };
}

export async function recordUpload(tx: Tx, workspaceId: string, userId: string, sizeBytes: number) {
  await tx.insert(usageLedger).values({
    workspaceId,
    userId,
    provider: "kipivo",
    model: "object_storage",
    storageBytes: sizeBytes,
    billingSource: "hosted",
    estimatedMicrocents: 0,
    settledAt: new Date(),
  });
}
