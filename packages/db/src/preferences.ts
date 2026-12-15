import { and, eq, sql } from "drizzle-orm";
import type { Database } from "./index";
import { userPreference } from "./schema";

export type SyncedTheme = "system" | "light" | "dark";

export interface SyncedPreferenceState {
  synced: boolean;
  theme: SyncedTheme;
  revision: number;
  updatedAt: string | null;
}

export type PutPreferenceResult =
  | { ok: true; state: SyncedPreferenceState }
  | { ok: false; conflict: true; current: SyncedPreferenceState };

function toState(
  row: { theme: string; revision: number; updatedAt: Date } | undefined,
): SyncedPreferenceState {
  if (!row) {
    return { synced: false, theme: "system", revision: 0, updatedAt: null };
  }
  const theme: SyncedTheme = row.theme === "light" || row.theme === "dark" ? row.theme : "system";
  return {
    synced: true,
    theme,
    revision: row.revision,
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function getUserPreference(
  db: Database,
  userId: string,
): Promise<SyncedPreferenceState> {
  const rows = await db
    .select({
      theme: userPreference.theme,
      revision: userPreference.revision,
      updatedAt: userPreference.updatedAt,
    })
    .from(userPreference)
    .where(eq(userPreference.userId, userId))
    .limit(1);
  return toState(rows[0]);
}

export async function putUserPreference(
  db: Database,
  userId: string,
  theme: SyncedTheme,
  expectedRevision: number,
): Promise<PutPreferenceResult> {
  if (expectedRevision === 0) {
    const inserted = await db
      .insert(userPreference)
      .values({ userId, theme, revision: 1 })
      .onConflictDoNothing({ target: userPreference.userId })
      .returning({
        theme: userPreference.theme,
        revision: userPreference.revision,
        updatedAt: userPreference.updatedAt,
      });
    if (inserted[0]) {
      return { ok: true, state: toState(inserted[0]) };
    }
    return { ok: false, conflict: true, current: await getUserPreference(db, userId) };
  }

  const updated = await db
    .update(userPreference)
    .set({
      theme,
      revision: sql`${userPreference.revision} + 1`,
      updatedAt: new Date(),
    })
    .where(and(eq(userPreference.userId, userId), eq(userPreference.revision, expectedRevision)))
    .returning({
      theme: userPreference.theme,
      revision: userPreference.revision,
      updatedAt: userPreference.updatedAt,
    });
  if (updated[0]) {
    return { ok: true, state: toState(updated[0]) };
  }
  return { ok: false, conflict: true, current: await getUserPreference(db, userId) };
}

export async function deleteUserPreference(db: Database, userId: string): Promise<void> {
  await db.delete(userPreference).where(eq(userPreference.userId, userId));
}
