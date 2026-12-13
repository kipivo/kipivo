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
