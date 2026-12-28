import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { beforeEach, describe, test } from "vitest";
import {
  decryptProviderSecret,
  encryptProviderSecret,
  getProviderCredentialSecret,
  removeProviderCredential,
  setProviderCredential,
} from "./credentials.js";
import * as schema from "./schema.js";
import { createTestDatabase } from "./testing.js";

const encryptionKey = randomBytes(32).toString("base64url");

test("encrypts credentials with authenticated metadata and rejects tampering", () => {
  const aad = "user\0deepseek\0web-search\0credential";
  const encrypted = encryptProviderSecret("sk-test-secret", encryptionKey, aad);
  assert.notEqual(encrypted.toString("utf8"), "sk-test-secret");
  assert.equal(decryptProviderSecret(encrypted, encryptionKey, aad), "sk-test-secret");
  assert.throws(() => decryptProviderSecret(encrypted, encryptionKey, aad + "-changed"));
  const last = encrypted.length - 1;
  encrypted[last] = encrypted[last]! ^ 1;
  assert.throws(() => decryptProviderSecret(encrypted, encryptionKey, aad));
});

describe("provider credential storage", () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>;

  // Budget cold PGlite startup and migrations separately from the credential operations.
  beforeEach(async () => {
    database = await createTestDatabase();
    return () => database.close();
  }, 30_000);

  test("stores only public metadata and replaces and removes one credential", async () => {
    const userId = randomUUID();
    await database.exec(
      `INSERT INTO "user" (id, name, email) VALUES ('${userId}', 'Ada', 'ada-${userId}@example.test')`,
    );
    const first = await setProviderCredential(database.db, {
      userId,
      provider: "deepseek",
      purpose: "web-search",
      secret: "sk-first-secret",
      encryptionKey,
    });
    assert.equal(first.hasKey, true);
    assert.equal(first.keyHint, "cret");
    assert.equal(
      await getProviderCredentialSecret(database.db, {
        userId,
        provider: "deepseek",
        purpose: "web-search",
        encryptionKey,
      }),
      "sk-first-secret",
    );
    const rows = await database.db
      .select({ ciphertext: schema.providerCredential.ciphertext })
      .from(schema.providerCredential)
      .where(eq(schema.providerCredential.userId, userId));
    assert.equal(rows.length, 1);
    assert.equal(Buffer.from(rows[0]!.ciphertext).includes(Buffer.from("sk-first-secret")), false);

    const second = await setProviderCredential(database.db, {
      userId,
      provider: "deepseek",
      purpose: "web-search",
      secret: "sk-second-secret",
      encryptionKey,
    });
    assert.equal(second.id, first.id);
    assert.equal(
      await getProviderCredentialSecret(database.db, {
        userId,
        provider: "deepseek",
        purpose: "web-search",
        encryptionKey,
      }),
      "sk-second-secret",
    );
    assert.equal(
      await removeProviderCredential(database.db, {
        userId,
        provider: "deepseek",
        purpose: "web-search",
      }),
      true,
    );
    assert.equal(
      await getProviderCredentialSecret(database.db, {
        userId,
        provider: "deepseek",
        purpose: "web-search",
        encryptionKey,
      }),
      null,
    );
  });
});
