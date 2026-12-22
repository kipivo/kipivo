import { createDemoAgent } from "./agent/demo.ts";
import { createSession } from "./agent/session.ts";
import { createTransport } from "./agent/transport.ts";
import { isDesktop, isDesktopWeb } from "./runtime.ts";

export type { AgentKind, ChatAccess, PromptImage, Turn } from "./agent/session.ts";
export { displayFile } from "./agent/steps.ts";
export { backgroundClient, workspace, type Inspection } from "./agent/transport.ts";

export {
  builtinModel,
  defaultModel,
  discoverModels,
  effortNames,
  matchesModel,
  modelKey,
  providerName,
  selectModel,
  sourceKey,
  type ChatModel,
  type ModelSelection,
} from "./agent/models.ts";

export { providerSettings, type ProviderInfo, type SaveProvider } from "./agent/transport.ts";

declare global {
  interface Window {
    readonly __KIPIVO_EXTERNAL_AGENT__?: boolean;
  }
}

export type Agent = ReturnType<typeof createSession>;

// A mounted workspace owns its history, provider handles and in-flight turn.
export function createAgent(current: () => boolean): Agent | null {
  if (isDesktop)
    return createSession(createTransport(current), window.__KIPIVO_EXTERNAL_AGENT__ === true);
  return isDesktopWeb ? createDemoAgent() : null;
}
