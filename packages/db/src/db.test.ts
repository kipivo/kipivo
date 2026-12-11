import assert from "node:assert/strict";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { eq, getTableName } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { CLOUD_MIGRATIONS_DIR } from "./client.js";
import { cloudSchema, devices, users } from "./schema.js";

test("cloudSchema defines zero-content cloud tables only (ADR-001)", () => {
  const tableNames = Object.values(cloudSchema).map((table) => getTableName(table));
  assert.deepEqual(tableNames.sort(), [
    "devices",
    "native_auth_codes",
    "pairing_sessions",
    "passkeys",
    "push_tokens",
    "sessions",
    "users",
  ]);
});

test("drizzle-kit generated migrations apply cleanly to PostgreSQL (PGlite) and enforce unique email + cascade delete", async () => {
  const pglite = new PGlite();
  try {
    const db = drizzle({ client: pglite });
    await migrate(db, { migrationsFolder: CLOUD_MIGRATIONS_DIR });

    await db.insert(users).values({
      id: "usr_pg_01",
      email: "owner@kipivo.dev",
      name: "Owner",
      passwordHash: "salt:hash",
    });

    await db.insert(devices).values({
      id: "dev_pg_01",
      ownerUserId: "usr_pg_01",
      label: "MacBook Pro",
      surface: "desktop",
      publicKeyFingerprint: "SHA256:0123456789abcdef",
    });

    // Duplicate email must fail unique index
    await assert.rejects(() =>
      db.insert(users).values({
        id: "usr_pg_02",
        email: "owner@kipivo.dev",
        name: "Duplicate",
        passwordHash: "salt:hash",
      }),
    );

    // Deleting user cascades to devices
    await db.delete(users).where(eq(users.id, "usr_pg_01"));
    const remainingDevices = await db.select().from(devices);
    assert.equal(remainingDevices.length, 0);
  } finally {
    await pglite.close();
  }
});
