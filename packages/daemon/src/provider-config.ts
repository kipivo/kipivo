import fs from "node:fs";
import path from "node:path";
import { ProviderPool, type ModelProviderProfile } from "@kipivo/core";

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

function resolveEnvFallback(secretKeyName?: string, provider?: string): string | undefined {
  if (secretKeyName === "provider.openai.api_key" || provider === "openai") {
    return process.env.OPENAI_API_KEY?.trim() || undefined;
  }
  if (secretKeyName === "provider.anthropic.api_key" || provider === "anthropic") {
    return process.env.ANTHROPIC_API_KEY?.trim() || undefined;
  }
  return undefined;
}

export class ProviderRegistry {
  readonly #stateDir: string;
  readonly #resolveSecret: (secretKeyName: string) => string | undefined;

  constructor(stateDir: string, resolveSecret: (secretKeyName: string) => string | undefined) {
    this.#stateDir = stateDir;
    this.#resolveSecret = resolveSecret;
  }

  loadProfiles(): ModelProviderProfile[] {
    const filePath = providersFilePath(this.#stateDir);
    if (!fs.existsSync(filePath)) {
      return DEFAULT_PROFILES.map((p) => ({ ...p }));
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as ModelProviderProfile[];
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed;
      }
    } catch {
      // Fallback to defaults
    }
    return DEFAULT_PROFILES.map((p) => ({ ...p }));
  }

  saveProfiles(profiles: readonly ModelProviderProfile[]): number {
    const filePath = providersFilePath(this.#stateDir);
    fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
    fs.writeFileSync(filePath, JSON.stringify(profiles, null, 2), { mode: 0o600 });
    return profiles.length;
  }

  resolveApiKeyForProfile(profile: ModelProviderProfile): string | undefined {
    const fromVault = profile.secretKeyName
      ? this.#resolveSecret(profile.secretKeyName)
      : undefined;
    return fromVault ?? resolveEnvFallback(profile.secretKeyName, profile.provider);
  }

  listWithStatus(): ProviderProfileStatus[] {
    return this.loadProfiles().map((p) => ({
      ...p,
      hasApiKey: Boolean(this.resolveApiKeyForProfile(p)),
    }));
  }

  createPool(): ProviderPool {
    const profiles = this.loadProfiles();
    // Prefer profiles that actually have an API key configured
    const prioritized = profiles.map((p, idx) => ({
      ...p,
      priority: this.resolveApiKeyForProfile(p)
        ? (p.priority ?? 10 + idx)
        : 1000 + (p.priority ?? idx),
    }));
    return new ProviderPool(prioritized);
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
