import { eq, isNotNull, sql } from "drizzle-orm";
import type { Db } from "@kipivo/db/factory";
import { mcpServers, promptLinks, providerCredentials, webhookTriggers } from "@kipivo/db/schema";
import { promptLinkContext, promptLinkVaultPurpose } from "../prompt-links";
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
  const draft = rotate(promptLinkVaultPurpose);
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`lock table provider_credentials, mcp_servers, webhook_triggers, prompt_links in share row exclusive mode`,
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
    const links = await tx.select().from(promptLinks);
    for (const link of links)
      await tx
        .update(promptLinks)
        .set({ encryptedText: draft(link.encryptedText, promptLinkContext(link)) })
        .where(eq(promptLinks.refHash, link.refHash));
    return { providers: providers.length, mcpServers: servers.length, webhooks: triggers.length };
  });
}
