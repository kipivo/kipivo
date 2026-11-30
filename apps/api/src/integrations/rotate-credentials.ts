import { eq, isNotNull, sql } from "drizzle-orm";
import type { Db } from "../db";
import { mcpServers, providerCredentials, webhookTriggers } from "../db/schema";
import { credentialsVault } from "./credentials";

export async function rotateCredentials(
  db: Db,
  oldSecret: string,
  newSecret: string,
  legacySecret?: string,
) {
  if (!oldSecret || !newSecret || oldSecret === newSecret)
    throw new Error("Supply two distinct credential secrets");
  const rotate = (purpose: string, allowLegacy = false) => {
    const oldVault = credentialsVault(oldSecret, purpose, allowLegacy ? legacySecret : undefined);
    const newVault = credentialsVault(newSecret, purpose);
    return (value: string, context: string) =>
      newVault.seal(oldVault.open(value, context), context);
  };
  const model = rotate("model-credentials");
  const mcp = rotate("mcp-credentials", true);
  const webhook = rotate("webhook-credentials");
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`lock table provider_credentials, mcp_servers, webhook_triggers in share row exclusive mode`,
    );
    const providers = await tx
      .select({
        id: providerCredentials.id,
        ownerId: providerCredentials.ownerId,
        encryptedApiKey: providerCredentials.encryptedApiKey,
      })
      .from(providerCredentials);
    for (const row of providers)
      await tx
        .update(providerCredentials)
        .set({ encryptedApiKey: model(row.encryptedApiKey, row.ownerId + ":" + row.id) })
        .where(eq(providerCredentials.id, row.id));
    const servers = await tx
      .select({
        id: mcpServers.id,
        ownerId: mcpServers.ownerId,
        encryptedHeaders: mcpServers.encryptedHeaders,
      })
      .from(mcpServers)
      .where(isNotNull(mcpServers.encryptedHeaders));
    for (const row of servers)
      await tx
        .update(mcpServers)
        .set({ encryptedHeaders: mcp(row.encryptedHeaders!, row.ownerId + ":" + row.id) })
        .where(eq(mcpServers.id, row.id));
    const triggers = await tx
      .select({
        id: webhookTriggers.id,
        workspaceId: webhookTriggers.workspaceId,
        encryptedSecret: webhookTriggers.encryptedSecret,
        issueApiToken: webhookTriggers.issueApiToken,
      })
      .from(webhookTriggers);
    for (const row of triggers)
      await tx
        .update(webhookTriggers)
        .set({
          encryptedSecret: webhook(row.encryptedSecret, row.workspaceId + ":" + row.id),
          issueApiToken: row.issueApiToken
            ? webhook(row.issueApiToken, row.workspaceId + ":" + row.id + ":issue")
            : null,
        })
        .where(eq(webhookTriggers.id, row.id));
    return { providers: providers.length, mcpServers: servers.length, webhooks: triggers.length };
  });
}
