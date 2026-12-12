import assert from "node:assert/strict";
import test from "node:test";
import { isDbErrorCode } from "@voidmix/drizzle";
import { createPgRepository } from "@voidmix/drizzle/pg/query";
import { createTestPg } from "@voidmix/drizzle/testing/pg";
import { getTableName } from "drizzle-orm";
import { CLOUD_MIGRATIONS_DIR } from "./client.js";
import { cloudSchema, devices, users } from "./schema.js";

test("cloudSchema defines zero-content cloud tables only (ADR-001)", () => {
  const tableNames = Object.values(cloudSchema).map((table) => getTableName(table));
  assert.deepEqual(tableNames.sort(), [
    "devices",
    "native_auth_codes",
    "oauth_accounts",
    "oauth_states",
    "pairing_sessions",
    "passkeys",
    "push_tokens",
    "sessions",
    "users",
  ]);
});

test("drizzle-kit generated migrations apply cleanly to PostgreSQL (PGlite) and enforce unique email + cascade delete", async () => {
  const pg = await createTestPg({ migrationsFolder: CLOUD_MIGRATIONS_DIR });
  try {
    const usersRepo = createPgRepository(pg.db, users, { idColumn: users.id });
    const devicesRepo = createPgRepository(pg.db, devices, { idColumn: devices.id });

    await usersRepo.insert({
      id: "usr_pg_01",
      email: "owner@kipivo.dev",
      name: "Owner",
      passwordHash: "salt:hash",
    });

    await devicesRepo.insert({
      id: "dev_pg_01",
      ownerUserId: "usr_pg_01",
      label: "MacBook Pro",
      surface: "desktop",
      publicKeyFingerprint: "SHA256:0123456789abcdef",
    });

    // Duplicate email must fail unique index with normalized UNIQUE_VIOLATION
    await assert.rejects(
      () =>
        usersRepo.insert({
          id: "usr_pg_02",
          email: "owner@kipivo.dev",
          name: "Duplicate",
          passwordHash: "salt:hash",
        }),
      (err) => isDbErrorCode(err, "UNIQUE_VIOLATION"),
    );

    // Deleting user cascades to devices
    assert.equal(await usersRepo.deleteById("usr_pg_01"), true);
    assert.equal(await devicesRepo.count(), 0);
  } finally {
    await pg.close();
  }
});
