import { isLocale, storageKey, type Locale } from "@kipivo/i18n";
import { modelKey, selectModel, type ChatModel, type ModelSelection } from "./models.js";
import { devicePreferences, modelPreference } from "./transport.js";

const favoriteKey = "kipivo.favoriteModels";
const themeKey = "kipivo.theme";
export type Appearance = { locale?: Locale; theme?: string };
type Device = Awaited<ReturnType<typeof devicePreferences>>;
type StoredSelection = Awaited<ReturnType<typeof modelPreference>>["selection"];

type PreferenceHost = {
  devicePreferences: typeof devicePreferences;
  modelPreference: typeof modelPreference;
};

function legacyValue(key: string) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function isFavorite(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 1024) return false;
  try {
    const parts: unknown = JSON.parse(value);
    return (
      Array.isArray(parts) &&
      parts.length === 3 &&
      parts.every((part) => typeof part === "string" && !/[\p{Cc}]/u.test(part)) &&
      ["codex", "pi", "acp", "kipivo"].includes(parts[0])
    );
  } catch {
    return false;
  }
}

function legacyPreferences(): Device {
  const locale = legacyValue(storageKey);
  const theme = legacyValue(themeKey);
  let favorites = null;
  try {
    const keys: unknown = JSON.parse(legacyValue(favoriteKey) ?? "null");
    if (Array.isArray(keys)) favorites = keys.filter(isFavorite);
  } catch {
    // A malformed favorite list should not discard language or appearance.
  }
  return {
    locale: isLocale(locale) ? locale : null,
    theme: theme === "light" || theme === "dark" || theme === "system" ? theme : null,
    favorites,
  };
}

// Encapsulate mutable preference state in an instantiable store so tests stay
// isolated while the desktop app reuses a single default instance.
export function createPreferenceStore(
  host: PreferenceHost = { devicePreferences, modelPreference },
) {
  let database = false;
  let favorites: string[] = [];
  let writes = Promise.resolve();
  const listeners = new Set<() => void>();
  const failures = new Set<string>();

  const status = {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    failed: () => failures.size > 0,
  };

  function report(key: string, failed: boolean) {
    if (failed) failures.add(key);
    else failures.delete(key);
    for (const listener of listeners) listener();
  }

  function persist(key: string, update: () => Promise<unknown>) {
    writes = writes.then(update).then(
      () => report(key, false),
      () => report(key, true),
    );
  }

  return {
    status,
    async initialize() {
      const legacy = legacyPreferences();
      const saved = await host.devicePreferences(true, legacy).catch(() => null);
      const snapshot =
        saved &&
        typeof saved === "object" &&
        "favorites" in saved &&
        "locale" in saved &&
        "theme" in saved
          ? saved
          : null;
      database = snapshot !== null;
      const values = snapshot ?? legacy;
      report("database", !database);
      favorites = values.favorites ?? [];
      if (database) {
        try {
          if (legacy.locale !== null) localStorage.removeItem(storageKey);
          if (legacy.theme !== null) localStorage.removeItem(themeKey);
          if (legacy.favorites !== null) localStorage.removeItem(favoriteKey);
        } catch {
          // The native profile already owns these values. Later imports are insert-only.
        }
      }
      return { ...values, database };
    },
    saveAppearance(change: Appearance) {
      if (database)
        persist(change.locale ? "locale" : "theme", () => host.devicePreferences(false, change));
    },
    loadFavorites() {
      return new Set(favorites);
    },
    saveFavorites(items: Set<string>) {
      const next = [...items];
      favorites = next;
      if (database) persist("favorites", () => host.devicePreferences(false, { favorites: next }));
      else {
        try {
          localStorage.setItem(favoriteKey, JSON.stringify(next));
        } catch {
          // Keep the current window usable without persistent storage.
        }
      }
    },
    saveModel(owner: string | null, selection: ModelSelection) {
      if (!database || !owner) return;
      const { model, effort, fast } = selection;
      persist(owner, () => host.modelPreference(owner, { model: modelKey(model), effort, fast }));
    },
    async loadModel(owner: string): Promise<StoredSelection> {
      if (!database) return null;
      await writes;
      return (await host.modelPreference(owner, null).catch(() => null))?.selection ?? null;
    },
  };
}

const defaultStore = createPreferenceStore();

export const preferenceStatus = defaultStore.status;
export const initializePreferences = () => defaultStore.initialize();
export const saveAppearance = (change: Appearance) => defaultStore.saveAppearance(change);
export const loadFavorites = () => defaultStore.loadFavorites();
export const saveFavorites = (items: Set<string>) => defaultStore.saveFavorites(items);
export const saveModel = (owner: string | null, selection: ModelSelection) =>
  defaultStore.saveModel(owner, selection);
export const loadModel = (owner: string) => defaultStore.loadModel(owner);

export function restoreModel(stored: StoredSelection, models: ChatModel[]) {
  if (!stored) return null;
  const model = models.find((item) => modelKey(item) === stored.model);
  if (!model) return null;
  const result = selectModel(model);
  // Model metadata and capabilities may have changed between launches.
  result.effort = model.levels.find((item) => item === stored.effort) ?? model.defaultEffort;
  result.fast = model.supportsFast && stored.fast;
  return result;
}
