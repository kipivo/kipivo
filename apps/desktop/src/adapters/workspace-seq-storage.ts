const SEQ_STORAGE_PREFIX = "kipivo.desktop.ws_seq.v1:";

export function readPersistedWorkspaceSeq(workspaceId: string): number {
  if (typeof window === "undefined") return 0;
  try {
    const raw = window.localStorage.getItem(`${SEQ_STORAGE_PREFIX}${workspaceId}`);
    if (!raw) return 0;
    const parsed = Number.parseInt(raw, 10);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
  } catch {
    return 0;
  }
}

export function writePersistedWorkspaceSeq(workspaceId: string, seq: number): void {
  if (typeof window === "undefined") return;
  if (!Number.isFinite(seq) || seq < 0) return;
  try {
    window.localStorage.setItem(`${SEQ_STORAGE_PREFIX}${workspaceId}`, String(Math.floor(seq)));
  } catch {
    // Ignore storage quota errors
  }
}
