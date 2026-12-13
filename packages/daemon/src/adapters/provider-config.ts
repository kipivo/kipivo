import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { ProviderPool, type ModelProviderProfile } from "@kipivo/core";
import { defineEnv } from "@voidmix/env";
import { z } from "zod";

export const ProviderProfileInputSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    provider: z.enum(["openai", "anthropic", "openai-compatible"]),
    modelId: z.string().trim().min(1).max(200),
    baseUrl: z
      .string()
      .trim()
      .url()
      .refine((url) => url.startsWith("https://") || url.startsWith("http://"), {
        message: "baseUrl must use http:// or https://",
      })
      .optional(),
    secretKeyName: z.string().trim().min(1).max(120).optional(),
    priority: z.number().int().min(0).max(10_000).optional(),
    contextWindow: z.number().int().positive().optional(),
    maxTokens: z.number().int().positive().optional(),
  })
  .refine((p) => p.provider !== "openai-compatible" || !!p.baseUrl, {
    path: ["baseUrl"],
    message: "OpenAI-compatible profiles require a base URL",
  });

export const ProviderProfileListSchema = z
  .array(ProviderProfileInputSchema)
  .min(1, "At least one provider profile is required")
  .refine(
    (profiles) => new Set(profiles.map((p) => p.name)).size === profiles.length,
    "Provider profile names must be unique",
  );

export interface ProviderProfileStatus extends ModelProviderProfile {
  hasApiKey: boolean;
}

const DEFAULT_PROFILES: readonly ModelProviderProfile[] = [
  {
    name: "openai-primary",
    provider: "openai",
    modelId: "gpt-5-codex",
    baseUrl: "https://api.openai.com/v1",
    secretKeyName: "provider.openai.api_key",
    priority: 10,
  },
  {
    name: "anthropic-fallback",
    provider: "anthropic",
    modelId: "claude-sonnet-4-5",
    baseUrl: "https://api.anthropic.com",
    secretKeyName: "provider.anthropic.api_key",
    priority: 20,
  },
];

function providersFilePath(stateDir: string): string {
  return path.join(stateDir, "providers.json");
}

const providerKeys = {
  OPENAI_API_KEY: z.string().trim().optional(),
  ANTHROPIC_API_KEY: z.string().trim().optional(),
};

function resolveEnvFallback(secretKeyName?: string, provider?: string): string | undefined {
  if (provider === "openai-compatible" || secretKeyName?.startsWith("provider.custom."))
    return undefined;
  const keys = defineEnv({ server: providerKeys });
  if (secretKeyName === "provider.openai.api_key" || provider === "openai") {
    return keys.OPENAI_API_KEY;
  }
  if (secretKeyName === "provider.anthropic.api_key" || provider === "anthropic") {
    return keys.ANTHROPIC_API_KEY;
  }
  return undefined;
}

function normalizeProfile(raw: z.infer<typeof ProviderProfileInputSchema>): ModelProviderProfile {
  return {
    name: raw.name,
    provider: raw.provider,
    modelId: raw.modelId,
    ...(raw.baseUrl ? { baseUrl: raw.baseUrl } : {}),
    ...(raw.secretKeyName ? { secretKeyName: raw.secretKeyName } : {}),
    ...(raw.priority !== undefined ? { priority: raw.priority } : {}),
    ...(raw.contextWindow !== undefined ? { contextWindow: raw.contextWindow } : {}),
    ...(raw.maxTokens !== undefined ? { maxTokens: raw.maxTokens } : {}),
  };
}

export function profileIdentity(profile: ModelProviderProfile) {
  return createHash("sha256")
    .update(
      JSON.stringify([
        profile.name,
        profile.provider,
        profile.modelId,
        profile.baseUrl,
        profile.secretKeyName,
      ]),
    )
    .digest("hex");
}
type ModelSource = { profileName: string; modelRevision: string };

function modelRequest(profile: ModelProviderProfile, apiKey: string) {
  const anthropic = profile.provider === "anthropic";
  const base = (
    profile.baseUrl ?? (anthropic ? "https://api.anthropic.com" : "https://api.openai.com/v1")
  ).replace(/\/+$/, "");
  const url = anthropic && !base.endsWith("/v1") ? base + "/v1/models" : base + "/models";
  const headers: Record<string, string> = anthropic
    ? { "x-api-key": apiKey, "anthropic-version": "2023-06-01" }
    : { authorization: `Bearer ${apiKey}` };
  return {
    url,
    init: {
      method: "GET",
      headers,
      signal: AbortSignal.timeout(12000),
      redirect: "error" as const,
    },
  };
}

async function readModelCatalog(res: Response) {
  if (!res.body) return undefined;
  const reader = res.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > 4 * 1024 * 1024) {
      await reader.cancel();
      return undefined;
    }
    chunks.push(Buffer.from(value));
  }
  const data = z
    .object({ data: z.array(z.object({ id: z.string() })) })
    .parse(JSON.parse(Buffer.concat(chunks).toString("utf8"))).data;
  return data;
}

export class ProviderRegistry {
  readonly #stateDir: string;
  readonly #resolveSecret: (secretKeyName: string) => string | undefined;
  #currentPool: { pool: ProviderPool; keyed: Set<string> };
  #revision = 0;

  constructor(stateDir: string, resolveSecret: (secretKeyName: string) => string | undefined) {
    this.#stateDir = stateDir;
    this.#resolveSecret = resolveSecret;
    this.#currentPool = this.#buildPoolFromDisk();
  }

  get revision(): number {
    return this.#revision;
  }

  loadProfiles(): ModelProviderProfile[] {
    const filePath = providersFilePath(this.#stateDir);
    if (!fs.existsSync(filePath)) {
      return DEFAULT_PROFILES.map((p) => ({ ...p }));
    }
    try {
      const rawJson = JSON.parse(fs.readFileSync(filePath, "utf8")) as unknown;
      const parsed = ProviderProfileListSchema.safeParse(rawJson);
      if (parsed.success) {
        return parsed.data.map(normalizeProfile);
      }
    } catch {
      // Fallback to defaults if file is corrupted
    }
    return DEFAULT_PROFILES.map((p) => ({ ...p }));
  }

  /**
   * Validates profiles against ProviderProfileListSchema, atomically writes providers.json
   * via tmp + rename (0600), and atomically replaces the active ProviderPool snapshot.
   * Any already-running Harness session retains its captured ProviderPool snapshot.
   */
  saveProfiles(profiles: readonly ModelProviderProfile[]): number {
    const validated = ProviderProfileListSchema.parse(profiles).map(normalizeProfile);
    const filePath = providersFilePath(this.#stateDir);
    const dir = path.dirname(filePath);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });

    const tmpPath = path.join(
      dir,
      `.providers.json.tmp.${process.pid}.${randomBytes(6).toString("hex")}`,
    );
    fs.writeFileSync(tmpPath, JSON.stringify(validated, null, 2), {
      encoding: "utf8",
      mode: 0o600,
    });
    fs.renameSync(tmpPath, filePath);

    this.#currentPool = this.#buildPool(validated);
    this.#revision += 1;
    return validated.length;
  }

  /**
   * Rebuilds and atomically swaps the active ProviderPool snapshot from disk + current secrets.
   */
  reload(): ProviderPool {
    this.#currentPool = this.#buildPoolFromDisk();
    this.#revision += 1;
    return this.#currentPool.pool;
  }

  /**
   * Returns the current immutable ProviderPool snapshot for a new Run.
   */
  getPoolSnapshot(): ProviderPool {
    // Desktop writes the vault separately from providers.json. Preserve cooldowns
    // while key availability is unchanged, and keep in-flight snapshots intact.
    const { pool, keyed } = this.#currentPool;
    if (
      pool
        .listProfiles()
        .some((p) => keyed.has(p.name) !== Boolean(this.resolveApiKeyForProfile(p)))
    ) {
      return this.reload();
    }
    return pool;
  }

  createPool(): ProviderPool {
    return this.#buildPoolFromDisk().pool;
  }

  resolveApiKeyForProfile(profile: ModelProviderProfile): string | undefined {
    const fromVault = profile.secretKeyName
      ? this.#resolveSecret(profile.secretKeyName)?.trim() || undefined
      : undefined;
    if (path.basename(path.dirname(this.#stateDir)) === "users") return fromVault;
    return fromVault ?? resolveEnvFallback(profile.secretKeyName, profile.provider);
  }

  listWithStatus(): ProviderProfileStatus[] {
    return this.loadProfiles().map((p) => ({
      ...p,
      hasApiKey: Boolean(this.resolveApiKeyForProfile(p)),
    }));
  }

  #buildPoolFromDisk() {
    return this.#buildPool(this.loadProfiles());
  }

  #buildPool(profiles: readonly ModelProviderProfile[]) {
    const keyed = new Set(
      profiles.filter((p) => this.resolveApiKeyForProfile(p)).map((p) => p.name),
    );
    const prioritized = profiles.map((p, idx) => ({
      ...p,
      priority: (keyed.has(p.name) ? 0 : 10001) + (p.priority ?? 10 + idx),
    }));
    return { pool: new ProviderPool(prioritized), keyed };
  }

  // Resolve the destination on the host. A shared key cannot be redirected by the form.
  #source(profiles: ModelProviderProfile[], input: ModelSource) {
    const source = profiles.find((p) => p.name === input.profileName);
    if (!source?.secretKeyName || profileIdentity(source) !== input.modelRevision) return;
    const apiKey = this.#resolveSecret(source.secretKeyName)?.trim();
    if (apiKey) return { source, apiKey };
  }

  addModel(input: ModelSource & { name: string; modelId: string }) {
    const profiles = this.loadProfiles();
    const { source } = this.#source(profiles, input) ?? {};
    if (!source) return "stale" as const;
    const name = input.name.trim(),
      modelId = input.modelId.trim();
    if (
      profiles.some(
        (p) =>
          p.name === name ||
          (p.modelId === modelId &&
            p.provider === source.provider &&
            p.baseUrl === source.baseUrl &&
            p.secretKeyName === source.secretKeyName),
      )
    )
      return "duplicate" as const;
    this.saveProfiles([
      ...profiles,
      {
        name,
        modelId,
        provider: source.provider,
        baseUrl: source.baseUrl,
        secretKeyName: source.secretKeyName,
        // Append without displacing any existing automatic selection.
        priority: 10000,
      },
    ]);
    return "added" as const;
  }

  removeModel(input: ModelSource, inUse: (name: string) => boolean) {
    const profiles = this.loadProfiles();
    const target = profiles.find((p) => p.name === input.profileName);
    if (!target || profileIdentity(target) !== input.modelRevision) return "stale" as const;
    if (profiles.length === 1) return "last" as const;
    if (inUse(target.name)) return "in-use" as const;
    // A vault entry may still be shared. Only modify the provider registry.
    this.saveProfiles(profiles.filter((p) => p !== target));
    return "removed" as const;
  }

  async availableModels(input: ModelSource, fetchImpl: typeof fetch = globalThis.fetch) {
    const resolved = this.#source(this.loadProfiles(), input);
    if (!resolved) return [];
    const { url, init } = modelRequest(resolved.source, resolved.apiKey);
    try {
      const res = await fetchImpl(url, init);
      if (!res.ok) {
        await res.body?.cancel();
        return [];
      }
      const data = await readModelCatalog(res);
      if (!data) return [];
      const ids = data
        .map((row) => row.id.trim())
        .filter(
          (id) =>
            id.length <= 200 &&
            /^[A-Za-z0-9][A-Za-z0-9._:/@+-]*$/.test(id) &&
            !id.includes(resolved.apiKey),
        );
      return [...new Set(ids)].sort().slice(0, 2000);
    } catch {
      return [];
    }
  }

  async testProfile(
    profileName: string,
    fetchImpl: typeof fetch = globalThis.fetch,
  ): Promise<{
    ok: boolean;
    profileName: string;
    provider: string;
    modelId: string;
    catalog?: "listed" | "missing" | "invalid";
    detail: string;
  }> {
    const profile = this.loadProfiles().find((p) => p.name === profileName);
    if (!profile) {
      return {
        ok: false,
        profileName,
        provider: "unknown",
        modelId: "unknown",
        detail: `Profile "${profileName}" not found`,
      };
    }

    const apiKey = this.resolveApiKeyForProfile(profile);
    if (!apiKey) {
      return {
        ok: false,
        profileName: profile.name,
        provider: profile.provider,
        modelId: profile.modelId,
        detail: `Missing API key (${profile.secretKeyName ?? "unset"}). Save it in Settings → Provider Keys.`,
      };
    }

    try {
      const { url, init } = modelRequest(profile, apiKey);
      const res = await fetchImpl(url, init);
      const info = {
        profileName: profile.name,
        provider: profile.provider,
        modelId: profile.modelId,
      };
      if (!res.ok) {
        await res.body?.cancel();
        return { ...info, ok: false, detail: `Provider returned HTTP ${res.status}` };
      }
      const models = await readModelCatalog(res).catch(() => undefined);
      if (!models) {
        return {
          ...info,
          ok: false,
          catalog: "invalid",
          detail: "Invalid model catalog. Check the base URL.",
        };
      }
      const listed = models.some(({ id }) => id.trim() === profile.modelId);
      return {
        ...info,
        ok: listed,
        catalog: listed ? "listed" : "missing",
        detail: listed
          ? "Model listed. Chat generation was not tested."
          : "Model not listed. Verify the model ID and base URL.",
      };
    } catch {
      return {
        ok: false,
        profileName: profile.name,
        provider: profile.provider,
        modelId: profile.modelId,
        detail: "Network error",
      };
    }
  }
}
