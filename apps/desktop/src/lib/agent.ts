import { createDemoAgent } from "./agent/demo.ts";
import { createSession } from "./agent/session.ts";
import { transport } from "./agent/transport.ts";
import { isDesktop, isDesktopWeb } from "./runtime.ts";

export type { AgentKind, CodexAccess, Turn } from "./agent/session.ts";

export {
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

declare global {
  interface Window {
    readonly __KIPIVO_EXTERNAL_AGENT__?: boolean;
  }
}

export const agent: ReturnType<typeof createSession> | null = isDesktop
  ? createSession(transport, window.__KIPIVO_EXTERNAL_AGENT__ === true)
  : isDesktopWeb
    ? createDemoAgent()
    : null;
