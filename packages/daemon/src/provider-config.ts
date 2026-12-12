import { randomBytes } from "node:crypto";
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

  async testProfile(
    profileName: string,
    fetchImpl: typeof fetch = globalThis.fetch,
  ): Promise<{
    ok: boolean;
    profileName: string;
    provider: string;
    modelId: string;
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

    const base = (
      profile.baseUrl ??
      (profile.provider === "anthropic" ? "https://api.anthropic.com" : "https://api.openai.com/v1")
    ).replace(/\/+$/, "");

    try {
      const url = profile.provider === "anthropic" ? `${base}/v1/models` : `${base}/models`;
      const headers: Record<string, string> =
        profile.provider === "anthropic"
          ? { "x-api-key": apiKey, "anthropic-version": "2023-06-01" }
          : { authorization: `Bearer ${apiKey}` };
      const res = await fetchImpl(url, { method: "GET", headers });
      return {
        ok: res.ok,
        profileName: profile.name,
        provider: profile.provider,
        modelId: profile.modelId,
        detail: res.ok
          ? `Connected (${url}, HTTP ${res.status})`
          : `Provider returned HTTP ${res.status}`,
      };
    } catch (err) {
      return {
        ok: false,
        profileName: profile.name,
        provider: profile.provider,
        modelId: profile.modelId,
        detail: err instanceof Error ? err.message : "Network error",
      };
    }
  }
}
