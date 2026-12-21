import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "vitest";
import { checkWorkspaceArchitecture } from "./run.mjs";

function check(t, unit, manifest, sources = {}, packages = {}) {
  const root = mkdtempSync(path.join(tmpdir(), "kipivo-arch-"));
  t.onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  function write(name, content) {
    const file = path.join(root, name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, content);
  }
  write(`${unit}/package.json`, JSON.stringify(manifest));
  for (const [name, content] of Object.entries(sources)) write(`${unit}/${name}`, content);
  for (const [dir, pkg] of Object.entries(packages))
    write(`${dir}/package.json`, JSON.stringify(pkg));
  return checkWorkspaceArchitecture(root);
}

test("checks application names and production dependencies, even when unused", (t) => {
  const errors = check(t, "apps/cli", {
    name: "@kipivo/cli",
    dependencies: { "@kipivo/core": "workspace:*", "@kipivo/client": "latest" },
  });
  assert.equal(errors.length, 3);
  assert.match(errors.join("\n"), /expected name "cli"/);
  assert.match(errors.join("\n"), /forbidden dependency "@kipivo\/core"/);
  assert.match(errors.join("\n"), /workspace:\* for "@kipivo\/client"/);
});

test("the API and the web app use separate authentication entry points", (t) => {
  const dependencies = { "@kipivo/auth": "workspace:*", "@kipivo/contract": "workspace:*" };
  const web = { name: "web", dependencies };
  const api = { name: "api", dependencies };
  const contract = 'import type { Contract } from "@kipivo/contract/api";';
  const client = 'import { authClient } from "@kipivo/auth/client";';
  const server = 'export * from "@kipivo/auth/server";';
  assert.deepEqual(check(t, "apps/web", web, { "src/index.tsx": client + contract }), []);
  assert.deepEqual(check(t, "apps/api", api, { "src/index.ts": server + contract }), []);
  assert.match(check(t, "apps/api", api, { "src/index.ts": client })[0], /auth\/server/);
  const errors = check(t, "apps/web", web, {
    "src/proxy.server.ts": server,
    "src/route.tsx": 'await import("@kipivo/contract/core");',
  });
  assert.equal(errors.length, 2);
  assert.match(errors.join("\n"), /auth\/client/);
  assert.match(errors.join("\n"), /contract\/api/);
});

test("only the API and server-side web proxy can import the address resolver", (t) => {
  const dependencies = { "@kipivo/auth": "workspace:*" };
  const proxy = 'import { clientIp } from "@kipivo/auth/proxy";';
  const web = { name: "web", dependencies };
  assert.deepEqual(
    check(t, "apps/api", { name: "api", dependencies }, { "src/app.ts": proxy }),
    [],
  );
  assert.deepEqual(check(t, "apps/web", web, { "src/proxy.server.ts": proxy }), []);
  assert.match(check(t, "apps/web", web, { "src/page.tsx": proxy })[0], /runtime-specific/);
  const client = { "src/client.ts": 'export * from "./proxy.ts";' };
  assert.match(check(t, "packages/auth", { name: "@kipivo/auth" }, client)[0], /server adapter/);
});

test("the browser auth client cannot expose its server adapter or the database", (t) => {
  const sources = {
    "src/server.ts": 'import "@kipivo/db/schema";',
    "src/client.ts": 'export * from "./server.ts"; await import("@kipivo/db");',
  };
  const auth = { name: "@kipivo/auth", dependencies: { "@kipivo/db": "workspace:*" } };
  const errors = check(t, "packages/auth", auth, sources);
  assert.equal(errors.length, 2);
  assert.match(errors.join("\n"), /server adapter/);
  assert.match(errors.join("\n"), /runtime-specific import "@kipivo\/db"/);
});

test("the web proxy can use Node APIs without exposing them to page code", (t) => {
  const errors = check(
    t,
    "apps/web",
    { name: "web" },
    {
      "src/proxy.server.ts": 'import { once } from "node:events";',
      "src/pages/account.ts":
        'import fs = require("node:fs"); import "better-auth/adapters/drizzle";',
      "src/router.tsx": 'type Handler = import("@orpc/server").Handler;',
    },
  );
  assert.equal(errors.length, 3);
  assert.match(errors.join("\n"), /node:fs/);
  assert.match(errors.join("\n"), /better-auth\/adapters\/drizzle/);
  assert.match(errors.join("\n"), /@orpc\/server/);
});

test("web and desktop share locale settings but load separate catalogs", (t) => {
  const dependencies = { "@kipivo/i18n": "workspace:*" };
  const web = { name: "web", dependencies };
  const desktop = { name: "desktop", dependencies };
  const root = 'import type { Locale } from "@kipivo/i18n";';
  const server = 'import "@kipivo/i18n/server";';
  const webCatalog = 'export * from "@kipivo/i18n/web";';
  const desktopCatalog = 'await import("@kipivo/i18n/desktop");';

  assert.deepEqual(
    check(t, "apps/web", web, {
      "src/index.tsx": root + webCatalog,
      "src/locale.server.ts": server,
    }),
    [],
  );
  assert.deepEqual(
    check(t, "apps/desktop", desktop, { "src/main.tsx": root + desktopCatalog }),
    [],
  );

  for (const [app, otherCatalog] of [
    [web, desktopCatalog],
    [desktop, webCatalog],
  ]) {
    const errors = check(t, `apps/${app.name}`, app, {
      "src/page.tsx": otherCatalog,
      "src/locale.ts": server,
    });
    assert.equal(errors.length, 2);
    assert.match(errors.join("\n"), /message catalog/);
    assert.match(errors.join("\n"), /runtime-specific import "@kipivo\/i18n\/server"/);
  }
  const ui = { name: "@kipivo/ui", dependencies };
  assert.match(check(t, "packages/ui", ui)[0], /forbidden dependency "@kipivo\/i18n"/);
});

test("only the i18n server adapter can load server helpers", (t) => {
  const errors = check(
    t,
    "packages/i18n",
    { name: "@kipivo/i18n" },
    {
      "src/server.ts": 'import "node:http"; import "@voidmix/intl/server";',
      "src/index.ts": 'export * from "./server.ts";',
      "src/web.ts": 'import "@voidmix/intl/server";',
      "src/desktop.ts": 'import "node:os";',
      "src/locale.test.ts": 'import "node:test";',
    },
  );
  assert.equal(errors.length, 3);
  assert.match(errors.join("\n"), /server adapter/);
  assert.match(errors.join("\n"), /runtime-specific import "@voidmix\/intl\/server"/);
  assert.match(errors.join("\n"), /runtime-specific import "node:os"/);
});

test("Tauri stays in the desktop app and Node APIs stay off the device UI", (t) => {
  const bridge = 'import { invoke } from "@tauri-apps/api/core";';
  const desktop = { name: "desktop", dependencies: { "@kipivo/ui": "workspace:*" } };
  const ui = {
    name: "@kipivo/ui",
    exports: { ".": "./src/index.tsx", "./theme.css": "./src/theme.css" },
  };
  const packages = { "packages/ui": ui, "apps/api": { name: "api" } };
  const errors = check(
    t,
    "apps/desktop",
    desktop,
    {
      "src/main.tsx":
        bridge + 'import "@kipivo/ui/theme.css?url"; import "@kipivo/ui/src/theme.ts";',
      "src/mistakes.ts": 'import "api/src/app.ts"; import "node:child_process";',
    },
    packages,
  );
  assert.equal(errors.length, 3);
  assert.match(errors.join("\n"), /public package entry/);
  assert.match(errors.join("\n"), /applications cannot be imported/);
  assert.match(errors.join("\n"), /node:child_process/);
  assert.match(check(t, "packages/ui", ui, { "src/index.tsx": bridge })[0], /runtime-specific/);
  assert.match(
    check(t, "packages/contract", { name: "@kipivo/contract" }, { "src/api.ts": bridge })[0],
    /runtime-specific/,
  );
});

test("shared tsconfig is a development dependency only", (t) => {
  const settings = { "@kipivo/tsconfig": "workspace:*" };
  const cli = { name: "cli", devDependencies: settings };
  assert.deepEqual(check(t, "apps/cli", cli), []);
  assert.match(
    check(t, "apps/cli", { name: "cli", dependencies: settings })[0],
    /forbidden dependency/,
  );
  assert.match(
    check(t, "apps/cli", cli, { "src/app.ts": 'import "@kipivo/tsconfig/node.json";' })[0],
    /undeclared dependency/,
  );
});

test("only serve may load the daemon, and only via dynamic import", (t) => {
  const cli = { name: "cli", dependencies: { "@kipivo/daemon": "workspace:*" } };
  const lazy = 'await import("@kipivo/daemon");';
  assert.deepEqual(check(t, "apps/cli", cli, { "src/commands/serve.ts": lazy }), []);
  const errors = check(t, "apps/cli", cli, {
    "src/index.ts": lazy,
    "src/commands/serve.ts": 'import "@kipivo/daemon";',
  });
  assert.equal(errors.length, 2);
  for (const error of errors) assert.match(error, /dynamically import/);
});

test("checks type imports, re-exports and paths that cross package boundaries", (t) => {
  const errors = check(
    t,
    "packages/client",
    { name: "@kipivo/client" },
    {
      "src/index.ts": `
      import type { A } from "@kipivo/core/types";
      export * from "../../core/src/index.ts";
      export { readFile } from "fs";
      // import "node:child_process";
    `,
      "src/index.test.ts": 'import { test } from "vitest";',
    },
  );
  assert.equal(errors.length, 3);
  assert.match(errors.join("\n"), /undeclared dependency/);
  assert.match(errors.join("\n"), /public package entry/);
  assert.match(errors.join("\n"), /runtime-specific import/);
});

test("Core accepts protocol types but keeps host adapters outside the kernel", (t) => {
  const errors = check(
    t,
    "packages/core",
    {
      name: "@kipivo/core",
      dependencies: { "@kipivo/protocol": "workspace:*" },
    },
    {
      "src/index.ts": `
      import type { Event } from "@kipivo/protocol/domain";
      const db = require("node:sqlite");
    `,
    },
  );
  assert.equal(errors.length, 1);
  assert.match(errors[0], /node:sqlite/);
});
