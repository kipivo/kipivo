import { eq } from "drizzle-orm";
import type { Database } from "./index.js";
import * as schema from "./schema.js";

export type StoredLocalePreference = "system" | "en" | "zh-CN";
export type StoredThemePreference = "system" | "light" | "dark";
export type StoredSendKeyPreference = "enter" | "modEnter";

export interface StoredUserPreferences {
  locale: StoredLocalePreference;
  theme: StoredThemePreference;
  sendKey: StoredSendKeyPreference;
  expandTools: boolean;
  terminalFontSize: number;
  customInstructions: string;
  updatedAt: string;
}

export interface StoredUserPreferencesPatch {
  locale?: StoredLocalePreference;
  theme?: StoredThemePreference;
  sendKey?: StoredSendKeyPreference;
  expandTools?: boolean;
  terminalFontSize?: number;
  customInstructions?: string;
}

const defaultPreferences: Omit<StoredUserPreferences, "updatedAt"> = {
  locale: "system",
  theme: "system",
  sendKey: "enter",
  expandTools: false,
  terminalFontSize: 12,
  customInstructions: "",
};

function normalizeLocale(value: string): StoredLocalePreference {
  return value === "en" || value === "zh-CN" ? value : "system";
}

function normalizeTheme(value: string): StoredThemePreference {
  return value === "light" || value === "dark" ? value : "system";
}

function normalizeSendKey(value: string): StoredSendKeyPreference {
  return value === "modEnter" ? "modEnter" : "enter";
}

function clampFontSize(value: number): number {
  return Math.max(10, Math.min(24, Math.trunc(value)));
}

function toPublic(row: typeof schema.userPreferences.$inferSelect): StoredUserPreferences {
  return {
    locale: normalizeLocale(row.locale),
    theme: normalizeTheme(row.theme),
    sendKey: normalizeSendKey(row.sendKey),
    expandTools: Boolean(row.expandTools),
    terminalFontSize: clampFontSize(row.terminalFontSize),
    customInstructions: row.customInstructions.slice(0, 4000),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function getUserPreferences(
  db: Database,
  userId: string,
): Promise<StoredUserPreferences> {
  const rows = await db
    .select()
    .from(schema.userPreferences)
    .where(eq(schema.userPreferences.userId, userId))
    .limit(1);
  if (!rows[0]) {
    return { ...defaultPreferences, updatedAt: "" };
  }
  return toPublic(rows[0]);
}

export async function updateUserPreferences(
  db: Database,
  userId: string,
  patch: StoredUserPreferencesPatch,
): Promise<StoredUserPreferences> {
  const current = await getUserPreferences(db, userId);
  const now = new Date();
  const next = {
    locale: patch.locale ?? current.locale,
    theme: patch.theme ?? current.theme,
    sendKey: patch.sendKey ?? current.sendKey,
    expandTools: patch.expandTools ?? current.expandTools,
    terminalFontSize:
      patch.terminalFontSize !== undefined
        ? clampFontSize(patch.terminalFontSize)
        : current.terminalFontSize,
    customInstructions:
      patch.customInstructions !== undefined
        ? patch.customInstructions.trim()
        : current.customInstructions,
    updatedAt: now,
  };
  const rows = await db
    .insert(schema.userPreferences)
    .values({ userId, ...next })
    .onConflictDoUpdate({
      target: schema.userPreferences.userId,
      set: next,
    })
    .returning();
  return rows[0] ? toPublic(rows[0]) : { ...next, updatedAt: now.toISOString() };
}

export async function resetUserPreferences(
  db: Database,
  userId: string,
): Promise<StoredUserPreferences> {
  const now = new Date();
  const next = { ...defaultPreferences, updatedAt: now };
  const rows = await db
    .insert(schema.userPreferences)
    .values({ userId, ...next })
    .onConflictDoUpdate({
      target: schema.userPreferences.userId,
      set: next,
    })
    .returning();
  return rows[0] ? toPublic(rows[0]) : { ...defaultPreferences, updatedAt: now.toISOString() };
}
