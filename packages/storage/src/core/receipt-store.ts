import type { DatabaseSync } from "node:sqlite";
import type { CommandReceiptRecord, DeviceNonce } from "@kipivo/protocol/domain";

export class ReceiptStore {
  constructor(private readonly db: DatabaseSync) {}

  get(commandId: string): CommandReceiptRecord | null {
    const row = this.db
      .prepare(
        "SELECT command_id, workspace_id, device_id, nonce, command_type, result_json, created_at FROM command_receipts WHERE command_id = ?",
      )
      .get(commandId) as
      | {
          command_id: string;
          workspace_id: string;
          device_id: string;
          nonce: string;
          command_type: string;
          result_json: string;
          created_at: string;
        }
      | undefined;
    if (!row) return null;
    return {
      commandId: row.command_id,
      workspaceId: row.workspace_id,
      deviceId: row.device_id,
      nonce: row.nonce,
      commandType: row.command_type,
      resultJson: row.result_json,
      createdAt: row.created_at,
    };
  }

  hasDeviceNonce({ deviceId, nonce }: DeviceNonce): boolean {
    const row = this.db
      .prepare("SELECT 1 FROM command_receipts WHERE device_id = :deviceId AND nonce = :nonce")
      .get({ deviceId, nonce });
    return row !== undefined;
  }

  insert(receipt: CommandReceiptRecord): void {
    this.db
      .prepare(
        `INSERT INTO command_receipts (
          command_id, workspace_id, device_id, nonce, command_type,
          result_json, created_at
        ) VALUES (
          :commandId, :workspaceId, :deviceId, :nonce, :commandType,
          :resultJson, :createdAt
        )`,
      )
      .run({
        commandId: receipt.commandId,
        workspaceId: receipt.workspaceId,
        deviceId: receipt.deviceId,
        nonce: receipt.nonce,
        commandType: receipt.commandType,
        resultJson: receipt.resultJson,
        createdAt: receipt.createdAt,
      });
  }
}
