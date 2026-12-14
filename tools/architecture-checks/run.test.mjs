import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { checkWorkspaceArchitecture } from "./run.mjs";

function createTempRepo(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kipivo-arch-test-"));
  for (const [relPath, content] of Object.entries(files)) {
    const full = path.join(dir, relPath);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, "utf8");
  }
  return dir;
}

test("blocks illegal cross-layer imports across core, cli, web, and mobile", () => {
  const dir = createTempRepo({
    "packages/core/package.json": JSON.stringify({ name: "@kipivo/core", dependencies: {} }),
    "packages/core/src/bad.ts":
      'import { DatabaseSync } from "node:sqlite";\nexport const x = DatabaseSync;\n',
    "apps/cli/package.json": JSON.stringify({
      name: "cli",
      dependencies: { "@kipivo/daemon": "workspace:*" },
    }),
    "apps/cli/src/commands/run.ts":
      'import { startDaemon } from "@kipivo/daemon";\nexport const y = startDaemon;\n',
    "apps/web/package.json": JSON.stringify({
      name: "web",
      dependencies: { "@kipivo/contract": "workspace:*", "@kipivo/auth": "workspace:*" },
    }),
    "apps/web/src/bad.ts":
      'import { coreContract } from "@kipivo/contract/core";\nimport { verifyPkceS256 } from "@kipivo/auth/server";\nexport const z = [coreContract, verifyPkceS256];\n',
    "apps/mobile/package.json": JSON.stringify({
      name: "mobile",
      dependencies: { "@kipivo/ui": "workspace:*" },
    }),
    "apps/mobile/src/desktop.ts": 'import { useLocale } from "@kipivo/i18n/desktop";\n',
    "apps/mobile/src/bad.ts":
      'import { Button } from "@kipivo/ui/web";\nexport const b = Button;\n',
  });

  try {
    const errors = checkWorkspaceArchitecture(dir);
    assert.equal(errors.length, 6, `Expected 6 errors, got: ${errors.join("\n")}`);
    assert.ok(errors.some((e) => e.includes("packages/core/src/bad.ts")));
    assert.ok(errors.some((e) => e.includes("apps/cli/src/commands/run.ts")));
    assert.ok(errors.some((e) => e.includes("apps/web/src/bad.ts") && e.includes("contract/core")));
    assert.ok(errors.some((e) => e.includes("apps/web/src/bad.ts") && e.includes("auth/server")));
    assert.ok(errors.some((e) => e.includes("apps/mobile/src/bad.ts")));
    assert.ok(errors.some((e) => e.includes("@kipivo/i18n/desktop")));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("allows apps/cli/src/commands/serve.ts to dynamically import @kipivo/daemon", () => {
  const dir = createTempRepo({
    "apps/cli/package.json": JSON.stringify({
      name: "cli",
      dependencies: { "@kipivo/daemon": "workspace:*" },
    }),
    "apps/cli/src/commands/serve.ts":
      'export async function serve() { const m = await import("@kipivo/daemon"); return m; }\n',
  });

  try {
    const errors = checkWorkspaceArchitecture(dir);
    assert.deepEqual(errors, []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("enforces packages/daemon internal layer DAG and blocks cross-domain cycles", () => {
  const dir = createTempRepo({
    "packages/daemon/package.json": JSON.stringify({ name: "@kipivo/daemon", dependencies: {} }),
    "packages/daemon/src/shared/ok.ts": "export const ok = 1;\n",
    "packages/daemon/src/adapters/ok.ts":
      'import { ok } from "../shared/ok.js";\nexport const a = ok;\n',
    "packages/daemon/src/adapters/bad.ts":
      'import { b } from "../bot/b.js";\nexport const x = b;\n',
    "packages/daemon/src/bot/b.ts": 'import { c } from "../assistant/c.js";\nexport const b = c;\n',
    "packages/daemon/src/assistant/c.ts": 'import { b } from "../bot/b.js";\nexport const c = b;\n',
    "packages/daemon/src/shared/bad.ts":
      'import { a } from "../adapters/ok.js";\nexport const s = a;\n',
  });

  try {
    const errors = checkWorkspaceArchitecture(dir);
    assert.equal(errors.length, 4, `Expected 4 errors, got: ${errors.join("\n")}`);
    assert.ok(
      errors.some((e) => e.includes("adapters/bad.ts") && e.includes('"adapters" -> "bot"')),
    );
    assert.ok(errors.some((e) => e.includes("bot/b.ts") && e.includes('"bot" -> "assistant"')));
    assert.ok(
      errors.some((e) => e.includes("assistant/c.ts") && e.includes('"assistant" -> "bot"')),
    );
    assert.ok(
      errors.some((e) => e.includes("shared/bad.ts") && e.includes('"shared" -> "adapters"')),
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("enforces packages/storage internal layer isolation across core, bot, and assistant", () => {
  const dir = createTempRepo({
    "packages/storage/package.json": JSON.stringify({ name: "@kipivo/storage", dependencies: {} }),
    "packages/storage/src/core/run-store.ts": "export const r = 1;\n",
    "packages/storage/src/bot/bad.ts":
      'import { r } from "../core/run-store.js";\nexport const b = r;\n',
    "packages/storage/src/assistant/bad.ts":
      'import { b } from "../bot/bad.js";\nexport const a = b;\n',
    "packages/storage/src/sqlite-storage.ts":
      'import { r } from "./core/run-store.js";\nexport const s = r;\n',
  });

  try {
    const errors = checkWorkspaceArchitecture(dir);
    assert.equal(errors.length, 2, `Expected 2 errors, got: ${errors.join("\n")}`);
    assert.ok(errors.some((e) => e.includes("bot/bad.ts") && e.includes('"bot" -> "core"')));
    assert.ok(
      errors.some((e) => e.includes("assistant/bad.ts") && e.includes('"assistant" -> "bot"')),
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("keeps apps/desktop/src/lib pure without React, Tauri, or feature layer imports", () => {
  const dir = createTempRepo({
    "apps/desktop/package.json": JSON.stringify({ name: "desktop", dependencies: {} }),
    "apps/desktop/src/lib/ok.ts": "export const ok = 1;\n",
    "apps/desktop/src/lib/bad.ts":
      'import { useState } from "react";\nimport { invoke } from "@tauri-apps/api/core";\nimport { X } from "../features/bot/x";\nexport const bad = [useState, invoke, X];\n',
  });

  try {
    const errors = checkWorkspaceArchitecture(dir);
    assert.equal(errors.length, 3, `Expected 3 errors, got: ${errors.join("\n")}`);
    assert.ok(errors.some((e) => e.includes("bad.ts") && e.includes('"react"')));
    assert.ok(errors.some((e) => e.includes("bad.ts") && e.includes('"@tauri-apps/api/core"')));
    assert.ok(errors.some((e) => e.includes("bad.ts") && e.includes("../features/bot/x")));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("daemon uses domain storage slices outside runtime and test fixtures", () => {
  const dir = createTempRepo({
    "packages/daemon/package.json": JSON.stringify({ name: "@kipivo/daemon" }),
    "packages/daemon/src/runtime/services.ts": 'import { SqliteStorage } from "@kipivo/storage";',
    "packages/daemon/src/bot/service.test.ts": 'import { SqliteStorage } from "@kipivo/storage";',
    "packages/daemon/src/bot/service.ts": 'import type { BotStorageSlice } from "@kipivo/storage";',
    "packages/daemon/src/assistant/bad.ts":
      'import type { SqliteStorage as DB } from "@kipivo/storage";',
  });
  try {
    const errors = checkWorkspaceArchitecture(dir);
    assert.equal(errors.length, 1);
    assert.match(errors[0], /assistant\/bad\.ts.*SqliteStorage/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("guards storage composition, object inputs and named SQL bindings", () => {
  const dir = createTempRepo({
    "packages/storage/package.json": JSON.stringify({ name: "@kipivo/storage" }),
    "packages/core/package.json": JSON.stringify({ name: "@kipivo/core" }),
    "packages/storage/src/sqlite-storage.ts": `export class SqliteStorage {
  runInTransaction<T>(fn: () => T) { return fn(); }
  getRun(id: string) { return this.runs.get(id); }
}`,
    "packages/storage/src/slices.ts": 'import type { SqliteStorage } from "./sqlite-storage.js";',
    "packages/core/src/ports/storage.ts": `interface RunRepository {
  update(id: string, version: number, patch: Patch): void;
}`,
    "packages/storage/src/bot/bot-library.ts":
      'db.prepare("DELETE FROM bot_memories WHERE bot_id=? AND id=?");',
    "packages/storage/src/assistant/assistant.ts":
      'db.prepare("DELETE FROM bot_assistant WHERE bot_id=:bot AND id=:id");',
    "packages/storage/src/core/run-store.ts": `export class RunStore {
  update({ id, version, patch }: UpdateInput) {
    this.db.prepare("UPDATE runs SET status = :status WHERE id = :id");
  }
  find(workspaceId: string, runId: string) {
    return this.db.prepare("SELECT * FROM runs WHERE workspace_id = ? AND id = ?");
  }
}`,
  });
  try {
    const errors = checkWorkspaceArchitecture(dir);
    assert.equal(errors.length, 5, errors.join("\n"));
    assert.ok(errors.some((e) => e.includes("Move getRun")));
    assert.ok(errors.some((e) => e.includes("named input for update")));
    assert.ok(errors.some((e) => e.includes("named input for find")));
    assert.equal(errors.filter((e) => e.includes("named SQLite parameters")).length, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("vanilla stores cannot import React, adapters or component types", () => {
  const dir = createTempRepo({
    "apps/desktop/package.json": JSON.stringify({ name: "desktop" }),
    "apps/web/package.json": JSON.stringify({ name: "web" }),
    "apps/desktop/src/stores/valid.ts":
      'import {createStore} from "zustand/vanilla"; import type {Data} from "../lib/types";',
    "apps/desktop/src/stores/bad.ts":
      'import type {View} from "../features/bot/view"; import {invoke} from "@tauri-apps/api/core";',
    "apps/web/src/stores/bad.ts":
      'import {useStore} from "zustand"; import {useState} from "react";',
  });
  try {
    const errors = checkWorkspaceArchitecture(dir);
    assert.equal(errors.length, 4, errors.join("\n"));
    assert.ok(errors.every((e) => e.includes("Vanilla stores")));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("limits local Drizzle to BotStore query helpers on node:sqlite", () => {
  const dir = createTempRepo({
    "packages/storage/package.json": JSON.stringify({ name: "@kipivo/storage" }),
    "packages/storage/src/bot/bot-store.ts": `
      import { enhanceSqlite } from "@voidmix/drizzle/sqlite/query";
      import { drizzle } from "drizzle-orm/node-sqlite";
      import { eq } from "drizzle-orm";
      import { createSqliteClient } from "@voidmix/drizzle/sqlite";
      import { createPgRepository } from "@voidmix/drizzle/pg/query";
    `,
    "packages/storage/src/bot/bot-tables.ts": 'import { text } from "drizzle-orm/sqlite-core";',
    "packages/storage/src/core/run-store.ts": 'import { drizzle } from "drizzle-orm/node-sqlite";',
    "packages/storage/src/sqlite-storage.ts": 'import Database from "better-sqlite3";',
  });
  try {
    const errors = checkWorkspaceArchitecture(dir);
    assert.equal(errors.length, 4, errors.join("\n"));
    for (const adapter of [
      "@voidmix/drizzle/sqlite",
      "@voidmix/drizzle/pg/query",
      "drizzle-orm/node-sqlite",
      "better-sqlite3",
    ]) {
      assert.ok(errors.some((error) => error.includes(`Forbidden storage adapter "${adapter}"`)));
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
