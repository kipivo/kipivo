// Validating a stored connection does not need the model SDK.
export interface ModelConfig {
  model: string;
  baseUrl: string;
  apiKey: string;
  contextWindow: number;
}

export function validateModel(config: ModelConfig) {
  const { model: id, contextWindow, apiKey: key } = config;
  const url = new URL(config.baseUrl);
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (
    !id ||
    !/^[\w./:@+-]{1,188}$/.test(id) ||
    (url.protocol !== "https:" && !(local && url.protocol === "http:")) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (!key && !local) ||
    key.length > 4096 ||
    /[^\x21-\x7E]/.test(key) ||
    !Number.isSafeInteger(contextWindow) ||
    contextWindow < 8192 ||
    contextWindow > 2_000_000
  )
    throw new Error("Invalid model configuration");
  return url;
}
