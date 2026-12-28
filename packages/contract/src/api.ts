import type { RouterContractClient } from "@orpc/contract";
import { accountContract } from "./routes/account.js";
import { credentialsContract } from "./routes/credentials.js";
import { preferencesContract } from "./routes/preferences.js";
import { relayContract } from "./routes/relay.js";
import { sessionsContract } from "./routes/sessions.js";
import { authCapabilitiesContract, capabilitiesContract, meContract } from "./routes/viewer.js";
import { webSearchContract } from "./routes/web-search.js";

export {
  localePreference,
  providerCredentialSet,
  sendKeyPreference,
  socialProvider,
  themePreference,
  userPreferences,
  userPreferencesUpdate,
  webSearchInput,
  webSearchResponse,
  webSearchResult,
} from "./schemas.js";
export type {
  ActiveSession,
  AuthCapabilities,
  ServiceCapabilities,
  LocalePreference,
  RelayTicket,
  SendKeyPreference,
  SocialProvider,
  ThemePreference,
  UserPreferences,
  UserPreferencesUpdate,
  Viewer,
  ProviderCredential,
  ProviderCredentialRemove,
  ProviderCredentialSet,
  WebSearchInput,
  WebSearchResponse,
  WebSearchResult,
} from "./schemas.js";

export const contract = {
  authCapabilities: authCapabilitiesContract,
  capabilities: capabilitiesContract,
  me: meContract,
  preferences: preferencesContract,
  sessions: sessionsContract,
  account: accountContract,
  credentials: credentialsContract,
  webSearch: webSearchContract,
  relay: relayContract,
};

export type ApiClient = RouterContractClient<typeof contract>;
