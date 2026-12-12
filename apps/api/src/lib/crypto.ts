import { createHash, randomBytes, randomUUID } from "node:crypto";

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function generateEntityId(prefix: string): string {
  return `${prefix}_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
}

export function generatePairingCode(): string {
  return randomBytes(6).toString("hex").toUpperCase();
}
