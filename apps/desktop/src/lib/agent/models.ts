import type { AgentKind, ExternalKind } from "./session.ts";
import { modelCatalog, type ProviderInfo, type Transport } from "./transport.ts";

type Launch = Extract<Parameters<Transport["start"]>[0], { kind: "codex" }>;
export type Effort = NonNullable<NonNullable<Launch["model"]>["effort"]>;
type Catalog = Awaited<ReturnType<typeof modelCatalog>>;

export const effortNames = {
  none: "None",
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra High",
  max: "Max",
  ultra: "Ultra",
  persistent: "Persistent",
} satisfies Record<Effort, string>;

export type ChatModel = {
  kind: AgentKind;
  provider: string;
  id: string;
  name: string;
  levels: Effort[];
  defaultEffort: Effort | null;
  supportsFast: boolean;
  connectionId?: string;
  supportsImages?: boolean;
};

export type ModelSelection = { model: ChatModel; effort: Effort | null; fast: boolean };

export function defaultModel(kind: AgentKind): ChatModel {
  return {
    kind,
    provider: "",
    id: "",
    name: "",
    levels: [],
    defaultEffort: null,
    supportsFast: false,
  };
}

export function builtinModel(profile: ProviderInfo): ChatModel {
  return {
    ...defaultModel("kipivo"),
    id: profile.model,
    name: profile.model,
    provider: profile.name,
    connectionId: profile.id,
  };
}

export function sourceKey(model: ChatModel) {
  if (model.kind === "kipivo") return "kipivo/" + model.connectionId;
  return model.kind === "pi" ? model.kind + "/" + model.provider : model.kind;
}

export function modelKey(model: ChatModel) {
  return JSON.stringify([model.kind, model.connectionId ?? model.provider, model.id]);
}

export function selectModel(model: ChatModel): ModelSelection {
  return { model, effort: model.defaultEffort, fast: false };
}

function modelName(name: string) {
  return name.replace(/(?:^|[ /_-])(?:codex|pi|acp)(?=$|[ /_-])/gi, "").trim();
}

const providerNames = new Map([
  ["anthropic", "Anthropic"],
  ["google", "Google"],
  ["google-ai-ultra", "Google AI Ultra"],
  ["google-gemini-cli", "Google Gemini"],
  ["google-vertex", "Google Vertex AI"],
  ["openai", "OpenAI API"],
  ["openrouter", "OpenRouter"],
  ["ollama", "Ollama"],
  ["deepseek", "DeepSeek"],
]);

// Keep provider identities distinct even when they serve the same model.
export function providerName(model: ChatModel) {
  if (model.kind === "kipivo") return model.provider;
  if (model.kind === "codex") return "OpenAI";
  return providerNames.get(model.provider) ?? modelName(model.provider);
}

function searchable(text: string) {
  return text
    .toLowerCase()
    .replace(/[\s/_-]+/g, " ")
    .trim();
}

export function matchesModel(model: ChatModel, query: string, labels: string[]) {
  const terms = searchable(query).split(" ");
  const text = searchable([model.provider, model.id, ...labels].join(" "));
  return terms.every((term) => {
    if (term === "pi" || term === "codex" || term === "acp") return model.kind === term;
    return text.includes(term);
  });
}

function isEffort(value: string): value is Effort {
  return Object.hasOwn(effortNames, value);
}

// Only public display metadata leaves the adapter. Never surface CLI diagnostics.
export function catalogModels(catalog: Catalog): ChatModel[] {
  if (catalog.models) {
    const result: ChatModel[] = [];
    const seen = new Set<string>();
    for (const row of catalog.models.toSorted((a, b) => a.priority - b.priority)) {
      const name = modelName(row.display_name);
      if (
        row.visibility !== "list" ||
        !name ||
        seen.has(row.slug) ||
        !/^[a-z\d][a-z\d._-]{0,95}$/i.test(row.slug)
      )
        continue;
      seen.add(row.slug);
      const levels = [
        ...new Set(row.supported_reasoning_levels.map((x) => x.effort).filter(isEffort)),
      ];
      result.push({
        kind: "codex",
        provider: "openai",
        id: row.slug,
        name,
        levels,
        defaultEffort: levels.find((level) => level === row.default_reasoning_level) ?? null,
        supportsFast: row.additional_speed_tiers.includes("fast"),
      });
    }
    return result;
  }
  // The offline listing prints provider, model, context, max-out, thinking, images.
  const models = new Map<string, ChatModel>();
  for (const line of catalog.table.split("\n")) {
    const match =
      /^([\w.-]{1,64})\s+([\w./:@+-]{1,188})\s+\S+\s+\S+\s+(?:yes|no)\s+(?:yes|no)\s*$/i.exec(
        line.trim(),
      );
    if (!match) continue;
    const [, provider, id] = match;
    if (!id || !provider) continue;
    const name = modelName(id)
      .replace(/^gpt-/i, "GPT-")
      .replace(/^claude-/i, "Claude ")
      .replace(
        /^gemini-(.+)$/i,
        (_, suffix: string) =>
          "Gemini " +
          suffix
            .split("-")
            .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
            .join(" "),
      );
    if (!name) continue;
    const model = {
      ...defaultModel("pi"),
      provider,
      id,
      name,
      supportsImages: /\s+yes$/i.test(line.trim()),
    };
    models.set(modelKey(model), model);
  }
  return [...models.values()];
}

export async function discoverModels(kind: ExternalKind) {
  if (kind !== "acp") {
    try {
      const models = catalogModels(await modelCatalog(kind));
      if (models.length) return models;
    } catch {
      // Older tools may still be able to send using their own default model.
    }
  }
  return [defaultModel(kind)];
}
