import type { RpcInput, RpcOutput } from "@kipivo/protocol";
import { ORPCError } from "@orpc/server";
import { and, asc, eq } from "drizzle-orm";
import { lockWorkspace, requireWorkspaceAccess } from "../access";
import type { Db, Tx } from "@kipivo/db/factory";
import { providerCredentials, user, userPreferences, workspaceOverrides } from "@kipivo/db/schema";
import { credentialsVault } from "../integrations/credentials";
import { integrationFetch, integrationUrl } from "../integrations/network";
import { audit } from "../observability";

type SettingsOutput = RpcOutput["settings"]["get"];
type CredentialRow = typeof providerCredentials.$inferSelect;
const accountDefaults: SettingsOutput["account"] = {
  credentialId: null,
  defaultModel: null,
  defaultThinkingLevel: null,
  defaultApprovalMode: null,
  dailySpendLimitCents: null,
  monthlySpendLimitCents: null,
};
const { monthlySpendLimitCents: _unused, ...workspaceDefaults } = accountDefaults;
const keys = Object.keys(workspaceDefaults) as (keyof typeof workspaceDefaults)[];

function credentialDto(row: CredentialRow) {
  const { id, provider, label, baseUrl, keyHint, inputCentsPerMillion, outputCentsPerMillion } =
    row;
  return { id, provider, label, baseUrl, keyHint, inputCentsPerMillion, outputCentsPerMillion };
}

export async function spendingSettings(db: Db | Tx, userId: string, workspaceId: string) {
  const [account] = await db
    .select()
    .from(userPreferences)
    .where(eq(userPreferences.userId, userId));
  const [workspace] = await db
    .select()
    .from(workspaceOverrides)
    .where(eq(workspaceOverrides.workspaceId, workspaceId));
  const base = account ?? accountDefaults;
  const override = workspace ?? workspaceDefaults;
  const effective = Object.fromEntries(
    keys.map((key) => [key, override[key] ?? base[key]]),
  ) as typeof workspaceDefaults;
  return {
    account: base,
    workspace: override,
    effective: { ...effective, monthlySpendLimitCents: base.monthlySpendLimitCents },
  };
}

async function ownedCredential(db: Db | Tx, userId: string, id: string) {
  const [row] = await db
    .select()
    .from(providerCredentials)
    .where(and(eq(providerCredentials.id, id), eq(providerCredentials.ownerId, userId)));
  if (!row) throw new ORPCError("NOT_FOUND");
  return row;
}

export function accountSettings(db: Db, encryptionSecret: string) {
  const vault = credentialsVault(encryptionSecret, "model-credentials");
  const keyContext = (ownerId: string, id: string) => `${ownerId}:${id}`;
  const decrypt = (row: CredentialRow) =>
    vault.open(row.encryptedApiKey, keyContext(row.ownerId, row.id));
  return {
    async get(userId: string, workspaceId: string) {
      const workspace = await requireWorkspaceAccess(db, userId, workspaceId);
      const result = await spendingSettings(db, userId, workspaceId);
      return {
        account: {
          ...Object.fromEntries(keys.map((key) => [key, result.account[key]])),
          monthlySpendLimitCents: result.account.monthlySpendLimitCents,
        } as SettingsOutput["account"],
        workspace: Object.fromEntries(
          keys.map((key) => [
            key,
            key === "credentialId" && workspace.ownerId !== userId ? null : result.workspace[key],
          ]),
        ) as SettingsOutput["workspace"],
        effective: {
          ...result.effective,
          credentialId:
            workspace.ownerId === userId
              ? result.effective.credentialId
              : result.account.credentialId,
        },
      };
    },
    async saveAccount(userId: string, input: RpcInput["settings"]["saveAccount"]) {
      return db.transaction(async (tx) => {
        await tx.select({ id: user.id }).from(user).where(eq(user.id, userId)).for("no key update");
        if (input.credentialId) await ownedCredential(tx, userId, input.credentialId);
        const [row] = await tx
          .insert(userPreferences)
          .values({ userId, ...input })
          .onConflictDoUpdate({
            target: userPreferences.userId,
            set: { ...input, updatedAt: new Date() },
          })
          .returning();
        if (!row) throw new Error("Could not save account preferences");
        return {
          ...Object.fromEntries(keys.map((key) => [key, row[key]])),
          monthlySpendLimitCents: row.monthlySpendLimitCents,
        } as SettingsOutput["account"];
      });
    },
    async saveWorkspace(
      userId: string,
      { workspaceId, ...input }: RpcInput["settings"]["saveWorkspace"],
    ) {
      return db.transaction(async (tx) => {
        const workspace = await lockWorkspace(tx, userId, workspaceId, "owner");
        if (input.credentialId && workspace.ownerId !== userId) throw new ORPCError("FORBIDDEN");
        if (input.credentialId) await ownedCredential(tx, userId, input.credentialId);
        if (workspace.ownerId !== userId) delete input.credentialId;
        const [row] = await tx
          .insert(workspaceOverrides)
          .values({ workspaceId, ...input })
          .onConflictDoUpdate({
            target: workspaceOverrides.workspaceId,
            set: { ...input, updatedAt: new Date() },
          })
          .returning();
        if (!row) throw new Error("Could not save workspace preferences");
        return Object.fromEntries(
          keys.map((key) => [key, row[key]]),
        ) as SettingsOutput["workspace"];
      });
    },
    async listCredentials(userId: string) {
      const rows = await db
        .select()
        .from(providerCredentials)
        .where(eq(providerCredentials.ownerId, userId))
        .orderBy(asc(providerCredentials.label));
      return rows.map(credentialDto);
    },
    async addCredential(
      ownerId: string,
      { apiKey, baseUrl, ...fields }: RpcInput["settings"]["addCredential"],
    ) {
      let url: string | null = null;
      try {
        if (fields.provider === "openai_compatible" && !baseUrl) throw new Error();
        if (baseUrl) {
          if (fields.provider === "openai") throw new Error();
          const parsed = integrationUrl(baseUrl);
          if (parsed.search) throw new Error();
          url = parsed.href.replace(/\/+$/, "");
        }
      } catch {
        throw new ORPCError("BAD_REQUEST");
      }
      const id = Bun.randomUUIDv7();
      const [row] = await db
        .insert(providerCredentials)
        .values({
          ...fields,
          ownerId,
          id,
          baseUrl: url,
          keyHint: `••••${apiKey.slice(-4)}`,
          encryptedApiKey: vault.seal(apiKey, keyContext(ownerId, id)),
        })
        .returning();
      if (!row) throw new Error("Could not save provider credential");
      audit("provider_credential_added", { user_id: ownerId, credential_id: id });
      return credentialDto(row);
    },
    async removeCredential(userId: string, id: string) {
      const [row] = await db
        .delete(providerCredentials)
        .where(and(eq(providerCredentials.id, id), eq(providerCredentials.ownerId, userId)))
        .returning();
      if (!row) throw new ORPCError("NOT_FOUND");
      audit("provider_credential_removed", { user_id: userId, credential_id: id });
    },
    async testCredential(userId: string, id: string) {
      const row = await ownedCredential(db, userId, id);
      try {
        const anthropic = row.provider === "anthropic";
        const defaultUrl = anthropic ? "https://api.anthropic.com" : "https://api.openai.com/v1";
        const endpoint = new URL(`${row.baseUrl ?? defaultUrl}${anthropic ? "/v1" : ""}/models`);
        const headers = new Headers(
          anthropic
            ? { "x-api-key": decrypt(row), "anthropic-version": "2023-06-01" }
            : { Authorization: `Bearer ${decrypt(row)}` },
        );
        const response = await integrationFetch(endpoint, AbortSignal.timeout(5_000))(endpoint, {
          headers,
        });
        await response.body?.cancel();
        if (!response.ok) throw new Error();
      } catch {
        throw new ORPCError("BAD_GATEWAY");
      }
    },
    async transcriptionCredential(userId: string, workspaceId: string) {
      const { effective } = await spendingSettings(db, userId, workspaceId);
      if (!effective.credentialId) return;
      const row = await ownedCredential(db, userId, effective.credentialId);
      if (row.provider !== "openai" && row.provider !== "openai_compatible") return;
      return { apiKey: decrypt(row), baseUrl: row.baseUrl ?? undefined };
    },
    async runtimeConfig(userId: string, workspaceId: string) {
      const { effective } = await spendingSettings(db, userId, workspaceId);
      if (!effective.credentialId || !effective.defaultModel) return;
      const row = await ownedCredential(db, userId, effective.credentialId);
      return {
        apiKey: decrypt(row),
        model: effective.defaultModel,
        baseUrl: row.baseUrl ?? undefined,
        provider: row.provider,
        inputCentsPerMillion: row.inputCentsPerMillion,
        outputCentsPerMillion: row.outputCentsPerMillion,
        thinking: effective.defaultThinkingLevel,
      };
    },
  };
}
