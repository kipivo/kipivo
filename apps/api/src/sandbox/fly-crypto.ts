import {
  createCipheriv,
  createDecipheriv,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
} from "node:crypto";
import { z } from "zod";

const literalLabel = Buffer.from("kipivo-fly-rpc-v1");
const encoded = z.string().regex(/^[\w-]+$/);

export const sealedMessage = z.object({
  iv: encoded,
  tag: encoded,
  data: encoded,
});

export function flyCrypto(guestPublicKey: string) {
  const guest = createPublicKey({
    key: Buffer.from(guestPublicKey, "base64url"),
    type: "spki",
    format: "der",
  });
  if (guest.asymmetricKeyType !== "x25519") throw new Error("Unexpected Fly guest key");
  const client = generateKeyPairSync("x25519");
  const shared = diffieHellman({ privateKey: client.privateKey, publicKey: guest });
  const requestId = randomBytes(16).toString("hex");
  const derive = (direction: string) =>
    Buffer.from(hkdfSync("sha256", shared, literalLabel, `${requestId}:${direction}`, 32));
  return {
    seal(message: unknown) {
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", derive("request"), iv);
      const data = Buffer.concat([cipher.update(JSON.stringify(message), "utf8"), cipher.final()]);
      return {
        requestId,
        key: client.publicKey.export({ type: "spki", format: "der" }).toString("base64url"),
        iv: iv.toString("base64url"),
        data: data.toString("base64url"),
        tag: cipher.getAuthTag().toString("base64url"),
      };
    },
    open(response: unknown): unknown {
      const { iv, tag, data } = sealedMessage.parse(response);
      const decipher = createDecipheriv(
        "aes-256-gcm",
        derive("response"),
        Buffer.from(iv, "base64url"),
        { authTagLength: 16 },
      );
      decipher.setAuthTag(Buffer.from(tag, "base64url"));
      return JSON.parse(
        Buffer.concat([decipher.update(Buffer.from(data, "base64url")), decipher.final()]).toString(
          "utf8",
        ),
      );
    },
  };
}
