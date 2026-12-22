import { createDemoAgent } from "./agent/demo.js";
import { createSession } from "./agent/session.js";
import { createTransport } from "./agent/transport.js";
import { isDesktop, isDesktopWeb } from "./runtime.js";

export type { AgentKind, ChatAccess, PromptImage, Turn } from "./agent/session.js";
export { fail } from "./agent/errors.js";
export { promptLimit } from "./agent/history.js";
export { displayFile } from "./agent/steps.js";
export { backgroundClient, workspace, type Inspection } from "./agent/transport.js";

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
} from "./agent/models.js";

export { controlSettings, openSettings, settingsChannel } from "./agent/settings.js";
export {
  initializePreferences,
  loadFavorites,
  loadModel,
  preferenceStatus,
  restoreModel,
  saveAppearance,
  saveFavorites,
  saveModel,
  type Appearance,
} from "./agent/preferences.js";
export { providerSettings, type ProviderInfo, type SaveProvider } from "./agent/transport.js";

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
