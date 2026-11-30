import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

export function credentialsVault(secret: string, purpose: string, legacySecret?: string) {
  const key = Buffer.from(hkdfSync("sha256", secret, "kipivo:v1", purpose, 32));
  const legacy =
    legacySecret && legacySecret !== secret ? credentialsVault(legacySecret, purpose) : undefined;
  return {
    seal(value: string, context: string) {
      const nonce = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", key, nonce);
      cipher.setAAD(Buffer.from(context));
      return Buffer.concat([
        nonce,
        cipher.update(value, "utf8"),
        cipher.final(),
        cipher.getAuthTag(),
      ]).toString("base64url");
    },
    open(value: string, context: string): string {
      try {
        const payload = Buffer.from(value, "base64url");
        const decipher = createDecipheriv("aes-256-gcm", key, payload.subarray(0, 12));
        decipher.setAAD(Buffer.from(context));
        decipher.setAuthTag(payload.subarray(-16));
        return Buffer.concat([
          decipher.update(payload.subarray(12, -16)),
          decipher.final(),
        ]).toString("utf8");
      } catch (error) {
        if (legacy) return legacy.open(value, context);
        throw error;
      }
    },
  };
}
