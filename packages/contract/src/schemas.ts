import { z } from "zod";

export const socialProvider = z.enum(["github", "google"]);
export const localePreference = z.enum(["system", "en", "zh-CN"]);
export const themePreference = z.enum(["system", "light", "dark"]);
export const sendKeyPreference = z.enum(["enter", "modEnter"]);
export const providerCredentialProvider = z.enum(["deepseek"]);
export const providerCredentialPurpose = z.enum(["web-search"]);

function hasControlChars(value: string) {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if ((code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) || code === 0x7f) {
      return true;
    }
  }
  return false;
}

function hasCredentialControlChars(value: string) {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

export const userPreferences = z.object({
  locale: localePreference,
  theme: themePreference,
  sendKey: sendKeyPreference,
  expandTools: z.boolean(),
  terminalFontSize: z.number().int().min(10).max(24),
  customInstructions: z.string().max(4000),
  updatedAt: z.string(),
});

export const userPreferencesUpdate = z.object({
  locale: localePreference.optional(),
  theme: themePreference.optional(),
  sendKey: sendKeyPreference.optional(),
  expandTools: z.boolean().optional(),
  terminalFontSize: z.number().int().min(10).max(24).optional(),
  customInstructions: z
    .string()
    .max(4000)
    .refine((value) => !hasControlChars(value))
    .optional(),
});

export const authCapabilities = z.object({
  providers: z.array(socialProvider),
  email: z.boolean(),
});

export const serviceCapabilities = authCapabilities.extend({
  webSearch: z.boolean(),
  relay: z.boolean(),
});

export const viewer = z.object({
  id: z.string(),
  name: z.string(),
  email: z.string(),
  emailVerified: z.boolean(),
  hasPassword: z.boolean(),
  createdAt: z.string(),
});

export const activeSession = z.object({
  id: z.string(),
  createdAt: z.string(),
  expiresAt: z.string(),
  ipAddress: z.string().nullable(),
  userAgent: z.string().nullable(),
  current: z.boolean(),
});

export const relayTicket = z.object({
  url: z.string(),
  ticket: z.string(),
  expiresAt: z.string(),
});

export const providerCredential = z.object({
  id: z.string().uuid(),
  provider: providerCredentialProvider,
  purpose: providerCredentialPurpose,
  hasKey: z.literal(true),
  keyHint: z.string().length(4),
  createdAt: z.string(),
  updatedAt: z.string(),
  lastUsedAt: z.string().nullable(),
});

export const providerCredentialSet = z.object({
  provider: providerCredentialProvider,
  purpose: providerCredentialPurpose,
  key: z
    .string()
    .trim()
    .min(8)
    .max(4096)
    .refine((value) => !hasCredentialControlChars(value)),
});

export const providerCredentialRemove = z.object({
  provider: providerCredentialProvider,
  purpose: providerCredentialPurpose,
});

export const webSearchInput = z.object({
  query: z
    .string()
    .trim()
    .min(1)
    .max(2000)
    .refine((value) => !hasCredentialControlChars(value)),
  count: z.number().int().min(1).max(8).default(5),
  originalQuestion: z
    .string()
    .trim()
    .min(1)
    .max(2000)
    .refine((value) => !hasCredentialControlChars(value))
    .optional(),
});

export const webSearchResult = z.object({
  title: z.string().max(512),
  url: z.string().url().max(2048),
  snippet: z.string().max(1200),
  summary: z.string().max(4000),
  siteName: z.string().max(256).nullable(),
  date: z.string().max(64).nullable(),
  authority: z.number().int().min(-1).max(4),
});

export const webSearchResponse = z.object({
  type: z.literal("text"),
  results: webSearchResult.array().max(8),
});

export type SocialProvider = z.infer<typeof socialProvider>;
export type LocalePreference = z.infer<typeof localePreference>;
export type ThemePreference = z.infer<typeof themePreference>;
export type SendKeyPreference = z.infer<typeof sendKeyPreference>;
export type UserPreferences = z.infer<typeof userPreferences>;
export type UserPreferencesUpdate = z.infer<typeof userPreferencesUpdate>;
export type ServiceCapabilities = z.infer<typeof serviceCapabilities>;
export type AuthCapabilities = z.infer<typeof authCapabilities>;
export type Viewer = z.infer<typeof viewer>;
export type ActiveSession = z.infer<typeof activeSession>;
export type RelayTicket = z.infer<typeof relayTicket>;
export type ProviderCredential = z.infer<typeof providerCredential>;
export type ProviderCredentialSet = z.infer<typeof providerCredentialSet>;
export type ProviderCredentialRemove = z.infer<typeof providerCredentialRemove>;
export type WebSearchInput = z.infer<typeof webSearchInput>;
export type WebSearchResult = z.infer<typeof webSearchResult>;
export type WebSearchResponse = z.infer<typeof webSearchResponse>;
