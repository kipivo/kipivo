import { toBase64, type KipivoClient } from "@kipivo/client";
import type { PtySignal } from "@kipivo/protocol/domain";

export interface MobilePtyViewState {
  ptyId: string;
  cols: number;
  rows: number;
  cursorRow: number;
  cursorCol: number;
  lines: string[];
  seq: number;
  readOnly: boolean;
}

export type MobilePtyActionGuardResult =
  | { ok: true; commandId: string }
  | { ok: false; code: "UNAUTHORIZED_SCOPE"; message: string };

/**
 * Mobile PTY viewer controller:
 * - Defaults to read-only (`pty:read`) snapshot viewing to prevent accidental mobile terminal input.
 * - Requires explicit `pty:write` capability grant before sending interactive bytes or signals.
 */
export class MobilePtyController {
  readonly #client: KipivoClient;
  #writeAuthorized = false;

  constructor(client: KipivoClient) {
    this.#client = client;
  }

  get canWrite(): boolean {
    return this.#writeAuthorized && this.#client.hasCapability("pty:write");
  }

  /**
   * Explicitly unlocks interactive PTY input after the user confirms elevated write mode
   * AND the Host hello handshake granted `pty:write`.
   */
  unlockWriteMode(): boolean {
    if (!this.#client.hasCapability("pty:write")) {
      this.#writeAuthorized = false;
      return false;
    }
    this.#writeAuthorized = true;
    return true;
  }

  lockReadOnly(): void {
    this.#writeAuthorized = false;
  }

  async fetchSnapshot(ptyId: string, maxLines = 40): Promise<MobilePtyViewState | null> {
    const snap = await this.#client.rpc.pty.snapshot({ ptyId });
    if (!snap) return null;
    const rawLines = snap.screenText.split(/\r?\n/);
    const lines = rawLines.length > maxLines ? rawLines.slice(-maxLines) : rawLines;
    return {
      ptyId: snap.ptyId,
      cols: snap.cols,
      rows: snap.rows,
      cursorRow: snap.cursorRow,
      cursorCol: snap.cursorCol,
      lines,
      seq: snap.seq,
      readOnly: !this.canWrite,
    };
  }

  async sendInput(
    workspaceId: string,
    ptyId: string,
    utf8Text: string,
  ): Promise<MobilePtyActionGuardResult> {
    if (!this.canWrite) {
      return {
        ok: false,
        code: "UNAUTHORIZED_SCOPE",
        message: "Mobile PTY is read-only by default; explicit pty:write grant is required",
      };
    }
    const res = await this.#client.sendCommand({
      workspaceId,
      body: {
        type: "pty.write",
        ptyId,
        dataBase64: toBase64(new TextEncoder().encode(utf8Text)),
      },
    });
    if (!res.ok) {
      return {
        ok: false,
        code: "UNAUTHORIZED_SCOPE",
        message: `${res.code}: ${res.message}`,
      };
    }
    return { ok: true, commandId: res.commandId };
  }

  async sendSignal(
    workspaceId: string,
    ptyId: string,
    signal: PtySignal,
  ): Promise<MobilePtyActionGuardResult> {
    if (!this.canWrite) {
      return {
        ok: false,
        code: "UNAUTHORIZED_SCOPE",
        message: "Mobile PTY is read-only by default; explicit pty:write grant is required",
      };
    }
    const res = await this.#client.sendCommand({
      workspaceId,
      body: { type: "pty.signal", ptyId, signal },
    });
    if (!res.ok) {
      return {
        ok: false,
        code: "UNAUTHORIZED_SCOPE",
        message: `${res.code}: ${res.message}`,
      };
    }
    return { ok: true, commandId: res.commandId };
  }
}
