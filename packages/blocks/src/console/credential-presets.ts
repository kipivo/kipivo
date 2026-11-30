import type { RpcInput } from "@kipivo/protocol";

type Provider = RpcInput["settings"]["addCredential"]["provider"];
type Preset = {
  label: string;
  provider: Provider;
  url?: string;
  rates?: { model: string; input: number; output: number };
};

export const credentialPresets = {
  openai: {
    label: "OpenAI",
    provider: "openai",
    rates: { model: "GPT-5 mini", input: 25, output: 200 },
  },
  openrouter: {
    label: "OpenRouter",
    provider: "openai_compatible",
    url: "https://openrouter.ai/api/v1",
  },
  anthropic: {
    label: "Anthropic",
    provider: "anthropic",
    url: "https://api.anthropic.com",
    rates: { model: "Claude Sonnet 5.5", input: 200, output: 1000 },
  },
  deepseek: {
    label: "DeepSeek",
    provider: "openai_compatible",
    url: "https://api.deepseek.com",
    rates: { model: "DeepSeek Flash", input: 30, output: 120 },
  },
  compatible: { label: "OpenAI-compatible", provider: "openai_compatible" },
  ollama: { label: "Ollama", provider: "openai_compatible" },
} as Record<"openai" | "openrouter" | "anthropic" | "deepseek" | "compatible" | "ollama", Preset>;
