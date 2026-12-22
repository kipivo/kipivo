import type { Turn } from "../../lib/agent.js";

/**
 * Serializes foreground chat turns, exclusive state transitions (model switch,
 * folder reset, access prompt), and stop/intervene signals outside React refs so
 * early returns or thrown errors can never leave the UI stuck in a busy state.
 */
export function createTurnGate(onChanging: (changing: boolean) => void) {
  let changing = false;
  let active: Turn | null = null;
  let stopping: Turn | null = null;
  let intervene: Turn | null = null;

  function setChanging(value: boolean) {
    if (changing === value) return;
    changing = value;
    onChanging(value);
  }

  return {
    get active() {
      return active;
    },
    get changing() {
      return changing;
    },
    isBusy() {
      return changing || active !== null;
    },
    async runChange<T>(update: () => Promise<T>): Promise<T | undefined> {
      if (changing || active !== null) return undefined;
      setChanging(true);
      try {
        return await update();
      } finally {
        setChanging(false);
      }
    },
    async withChange<T>(update: () => Promise<T>): Promise<T> {
      setChanging(true);
      try {
        return await update();
      } finally {
        setChanging(false);
      }
    },
    beginTurn(turn: Turn) {
      active = turn;
      stopping = null;
      intervene = null;
    },
    finishTurn() {
      active = null;
      stopping = null;
      intervene = null;
      setChanging(false);
    },
    isInterrupted() {
      return intervene !== null && intervene === active;
    },
    beginStop(priority: boolean): Turn | null {
      const turn = active;
      if (!turn || stopping === turn) return null;
      stopping = turn;
      if (priority) intervene = turn;
      return turn;
    },
    isActive(turn: Turn) {
      return active === turn;
    },
    cancelStop(turn: Turn, priority: boolean) {
      if (active !== turn) return false;
      if (priority) intervene = null;
      stopping = null;
      return true;
    },
  };
}

export type TurnGate = ReturnType<typeof createTurnGate>;
