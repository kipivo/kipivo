import { create } from "zustand";

export type CommandPaletteMode = "closed" | "search" | "dispatch";

const maxDraftEntries = 50;

export interface ConsoleUiState {
  drawerOpen: boolean;
  commandMode: CommandPaletteMode;
  commandReturnFocus: HTMLElement | null;
  botDrafts: Record<string, string>;
  setDrawerOpen: (open: boolean) => void;
  openCommandPalette: (returnFocus?: HTMLElement | null) => void;
  setCommandMode: (mode: CommandPaletteMode) => void;
  closeCommandPalette: () => void;
  setBotDraft: (botId: string, text: string) => void;
  clearBotDraft: (botId: string) => void;
}

export const useConsoleUi = create<ConsoleUiState>()((set) => ({
  drawerOpen: false,
  commandMode: "closed",
  commandReturnFocus: null,
  botDrafts: {},
  setDrawerOpen: (drawerOpen) => set({ drawerOpen }),
  openCommandPalette: (returnFocus = null) =>
    set({ commandMode: "search", commandReturnFocus: returnFocus }),
  setCommandMode: (commandMode) =>
    set((state) => ({
      commandMode,
      commandReturnFocus: commandMode === "closed" ? null : state.commandReturnFocus,
    })),
  closeCommandPalette: () => set({ commandMode: "closed", commandReturnFocus: null }),
  setBotDraft: (botId, text) =>
    set((state) => {
      if (!text) {
        if (!(botId in state.botDrafts)) return state;
        const { [botId]: _, ...rest } = state.botDrafts;
        return { botDrafts: rest };
      }
      const next = { ...state.botDrafts };
      delete next[botId];
      next[botId] = text;
      const keys = Object.keys(next);
      if (keys.length > maxDraftEntries) {
        delete next[keys[0]!];
      }
      return { botDrafts: next };
    }),
  clearBotDraft: (botId) =>
    set((state) => {
      if (!(botId in state.botDrafts)) return state;
      const { [botId]: _, ...rest } = state.botDrafts;
      return { botDrafts: rest };
    }),
}));
