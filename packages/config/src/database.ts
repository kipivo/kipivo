import { definePreset, z } from "@voidmix/env";

export const databaseEnv = definePreset({
  id: "database",
  server: {
    DATABASE_URL: z.string().refine((value) => {
      const url = URL.parse(value);
      return url && ["postgres:", "postgresql:"].includes(url.protocol) && url.hostname !== "";
    }),
  },
});

const keyBytes = 32;
export function decodeCredentialEncryptionKey(value: string): Buffer {
  const key = Buffer.from(value.trim(), "base64url");
  if (key.length !== keyBytes) throw new Error("CREDENTIALS_KEY must decode to 32 bytes.");
  return key;
}
