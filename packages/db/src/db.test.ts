import assert from "node:assert/strict";
import test from "node:test";
import { getTableName } from "drizzle-orm";
import { cloudSchema } from "./schema.js";

test("cloudSchema defines zero-content cloud tables only (ADR-001)", () => {
  const tableNames = Object.values(cloudSchema).map((table) => getTableName(table));
  assert.deepEqual(tableNames.sort(), [
    "devices",
    "pairing_sessions",
    "passkeys",
    "push_tokens",
    "sessions",
    "users",
  ]);
});
