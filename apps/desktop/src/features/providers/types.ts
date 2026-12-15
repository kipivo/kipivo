/**
 * Client-side provider & model capability contracts mirrored from Go
 * internal/provider (see docs/providers.md). Raw API keys never cross back
 * into the WebView once saved.
 */

export interface ProviderCapabilities {
  streaming: boolean;
  toolCalls: boolean;
  vision: boolean;
  reasoning: boolean;
  structuredOutput: boolean;
  contextWindow: number;
  maxOutputTokens: number;
}

export interface ModelSpec {
  providerId: string;
  modelId: string;
  displayName: string;
  capabilityRevision: string;
  capabilities: ProviderCapabilities;
}

export interface ProviderSummary {
  id: string;
  displayName: string;
  endpoint: string;
  hasCredential: boolean;
}

export interface ProviderGateway {
  listProviders(): Promise<ProviderSummary[]>;
  resolveModel(providerId: string, modelId: string): Promise<ModelSpec>;
  setCredential(providerId: string, secret: string): Promise<void>;
  deleteCredential(providerId: string): Promise<void>;
}
