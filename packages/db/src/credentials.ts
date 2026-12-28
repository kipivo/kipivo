import { randomUUID, createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { decodeCredentialEncryptionKey } from "@kipivo/config/database";
import { and, desc, eq } from "drizzle-orm";
import type { Database } from "./index.js";
import * as schema from "./schema.js";

const envelopeVersion = 1;
const keyBytes = 32;
const nonceBytes = 12;
const tagBytes = 16;

export const providerCredentialProviders = ["deepseek"] as const;
export const providerCredentialPurposes = ["web-search"] as const;
export type ProviderCredentialProvider = (typeof providerCredentialProviders)[number];
export type ProviderCredentialPurpose = (typeof providerCredentialPurposes)[number];

export class ProviderCredentialInputError extends Error {
  constructor() {
    super("Provider credential is invalid.");
    this.name = "ProviderCredentialInputError";
  }
}

export interface ProviderCredentialPublic {
  id: string;
  provider: ProviderCredentialProvider;
  purpose: ProviderCredentialPurpose;
  hasKey: true;
  keyHint: string;
  createdAt: string;
  updatedAt: string;
  lastUsedAt: string | null;
}

function asKey(value: string | Uint8Array): Buffer {
  const key = typeof value === "string" ? decodeCredentialEncryptionKey(value) : Buffer.from(value);
  if (key.length !== keyBytes) throw new Error("Credential encryption key must be 32 bytes.");
  return key;
}

function associatedData(
  userId: string,
  provider: ProviderCredentialProvider,
  purpose: ProviderCredentialPurpose,
  id: string,
) {
  return `${userId}\0${provider}\0${purpose}\0${id}`;
}

export function validateProviderSecret(value: string): string {
  const secret = value.trim();
  if (
    secret.length < 8 ||
    secret.length > 4096 ||
    [...secret].some((character) => {
      const code = character.charCodeAt(0);
      return code < 0x20 || code === 0x7f;
    })
  ) {
    throw new ProviderCredentialInputError();
  }
  return secret;
}

export function encryptProviderSecret(
  secret: string,
  encryptionKey: string | Uint8Array,
  aad: string,
): Buffer {
  const nonce = randomBytes(nonceBytes);
  const cipher = createCipheriv("aes-256-gcm", asKey(encryptionKey), nonce);
  cipher.setAAD(Buffer.from(aad, "utf8"));
  const ciphertext = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
  return Buffer.concat([Buffer.from([envelopeVersion]), nonce, cipher.getAuthTag(), ciphertext]);
}

export function decryptProviderSecret(
  envelope: Uint8Array,
  encryptionKey: string | Uint8Array,
  aad: string,
): string {
  const raw = Buffer.from(envelope);
  if (raw.length < 1 + nonceBytes + tagBytes || raw[0] !== envelopeVersion) {
    throw new Error("Unsupported provider credential envelope.");
  }
  const nonce = raw.subarray(1, 1 + nonceBytes);
  const tag = raw.subarray(1 + nonceBytes, 1 + nonceBytes + tagBytes);
  const ciphertext = raw.subarray(1 + nonceBytes + tagBytes);
  const decipher = createDecipheriv("aes-256-gcm", asKey(encryptionKey), nonce);
  decipher.setAAD(Buffer.from(aad, "utf8"));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
}

function toPublic(row: typeof schema.providerCredential.$inferSelect): ProviderCredentialPublic {
  return {
    id: row.id,
    provider: row.provider as ProviderCredentialProvider,
    purpose: row.purpose as ProviderCredentialPurpose,
    hasKey: true,
    keyHint: row.keyHint,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
  };
}

function rowAad(row: {
  id: string;
  userId: string;
  provider: ProviderCredentialProvider;
  purpose: ProviderCredentialPurpose;
}) {
  return associatedData(row.userId, row.provider, row.purpose, row.id);
}

export async function listProviderCredentials(
  db: Database,
  userId: string,
): Promise<ProviderCredentialPublic[]> {
  const rows = await db
    .select()
    .from(schema.providerCredential)
    .where(eq(schema.providerCredential.userId, userId))
    .orderBy(desc(schema.providerCredential.updatedAt));
  return rows.map(toPublic);
}

export async function setProviderCredential(
  db: Database,
  input: {
    userId: string;
    provider: ProviderCredentialProvider;
    purpose: ProviderCredentialPurpose;
    secret: string;
    encryptionKey: string | Uint8Array;
  },
): Promise<ProviderCredentialPublic> {
  const secret = validateProviderSecret(input.secret);
  const existing = await db
    .select()
    .from(schema.providerCredential)
    .where(
      and(
        eq(schema.providerCredential.userId, input.userId),
        eq(schema.providerCredential.provider, input.provider),
        eq(schema.providerCredential.purpose, input.purpose),
      ),
    )
    .limit(1);
  const id = existing[0]?.id ?? randomUUID();
  const now = new Date();
  const row = {
    id,
    userId: input.userId,
    provider: input.provider,
    purpose: input.purpose,
    ciphertext: encryptProviderSecret(
      secret,
      input.encryptionKey,
      rowAad({ id, userId: input.userId, provider: input.provider, purpose: input.purpose }),
    ),
    keyVersion: envelopeVersion,
    keyHint: secret.slice(-4),
    updatedAt: now,
  };
  const rows = await db
    .insert(schema.providerCredential)
    .values(existing[0] ? row : { ...row, createdAt: now })
    .onConflictDoUpdate({
      target: [
        schema.providerCredential.userId,
        schema.providerCredential.provider,
        schema.providerCredential.purpose,
      ],
      set: {
        // The id is part of the AES-GCM associated data. Keep it paired with
        // the ciphertext when two first writes race on the unique key.
        id: row.id,
        ciphertext: row.ciphertext,
        keyVersion: row.keyVersion,
        keyHint: row.keyHint,
        updatedAt: row.updatedAt,
      },
    })
    .returning();
  if (!rows[0]) throw new Error("Provider credential was not saved.");
  return toPublic(rows[0]);
}

export async function getProviderCredentialSecret(
  db: Database,
  input: {
    userId: string;
    provider: ProviderCredentialProvider;
    purpose: ProviderCredentialPurpose;
    encryptionKey: string | Uint8Array;
  },
): Promise<string | null> {
  const rows = await db
    .select()
    .from(schema.providerCredential)
    .where(
      and(
        eq(schema.providerCredential.userId, input.userId),
        eq(schema.providerCredential.provider, input.provider),
        eq(schema.providerCredential.purpose, input.purpose),
      ),
    )
    .limit(1);
  const row = rows[0];
  if (!row) return null;
  return decryptProviderSecret(
    row.ciphertext,
    input.encryptionKey,
    rowAad({
      id: row.id,
      userId: row.userId,
      provider: row.provider as ProviderCredentialProvider,
      purpose: row.purpose as ProviderCredentialPurpose,
    }),
  );
}

export async function removeProviderCredential(
  db: Database,
  input: {
    userId: string;
    provider: ProviderCredentialProvider;
    purpose: ProviderCredentialPurpose;
  },
): Promise<boolean> {
  const rows = await db
    .delete(schema.providerCredential)
    .where(
      and(
        eq(schema.providerCredential.userId, input.userId),
        eq(schema.providerCredential.provider, input.provider),
        eq(schema.providerCredential.purpose, input.purpose),
      ),
    )
    .returning({ id: schema.providerCredential.id });
  return rows.length > 0;
}

export async function markProviderCredentialUsed(
  db: Database,
  input: {
    userId: string;
    provider: ProviderCredentialProvider;
    purpose: ProviderCredentialPurpose;
  },
) {
  await db
    .update(schema.providerCredential)
    .set({ lastUsedAt: new Date() })
    .where(
      and(
        eq(schema.providerCredential.userId, input.userId),
        eq(schema.providerCredential.provider, input.provider),
        eq(schema.providerCredential.purpose, input.purpose),
      ),
    );
}
