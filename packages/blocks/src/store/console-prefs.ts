import { create } from "zustand";
import { createJSONStorage, persist, type StateStorage } from "zustand/middleware";

const noopStorage: StateStorage = {
  getItem: () => null,
  setItem: () => undefined,
  removeItem: () => undefined,
};

function browserStorage(): StateStorage {
  if (typeof window === "undefined") return noopStorage;
  try {
    return window.localStorage;
  } catch {
    return noopStorage;
  }
}

export interface ConsolePrefsState {
  sidebarCompact: boolean;
  setSidebarCompact: (compact: boolean) => void;
  toggleSidebarCompact: () => void;
}

export const useConsolePrefs = create<ConsolePrefsState>()(
  persist(
    (set) => ({
      sidebarCompact: false,
      setSidebarCompact: (sidebarCompact) => set({ sidebarCompact }),
      toggleSidebarCompact: () => set((state) => ({ sidebarCompact: !state.sidebarCompact })),
    }),
    {
      name: "kipivo.console.prefs",
      storage: createJSONStorage(browserStorage),
      partialize: (state) => ({ sidebarCompact: state.sidebarCompact }),
      skipHydration: true,
    },
  ),
);
