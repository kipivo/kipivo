import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "vitest";
import { resolveLocalImport } from "./resolve.mjs";
import { checkWorkspaceArchitecture } from "./run.mjs";

function check(t, unit, manifest, sources = {}, packages = {}) {
  const root = mkdtempSync(path.join(tmpdir(), "kipivo-arch-"));
  t.onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  function write(name, content) {
    const file = path.join(root, name);
    mkdirSync(path.dirname(file), { recursive: true });
    if (typeof content === "string") writeFileSync(file, content);
    else symlinkSync(content.link, file);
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

test("the desktop account adapter owns the public auth client and credential storage", (t) => {
  const desktop = { name: "desktop", dependencies: { "@kipivo/auth": "workspace:*" } };
  const client = 'import { createDesktopAuthClient } from "@kipivo/auth/client/desktop";';
  const allowed = {
    "src/lib/account.bindings.gen.ts": "export const commands = {};",
    "src/lib/account/device.ts": client,
    "src/lib/account/storage.ts": 'import { commands } from "../account.bindings.gen.js";',
    "src/lib/account.ts": 'import "./account/storage.js"; import "./account/device.js";',
    "src/features/account/view.ts": 'import "../../lib/account.js";',
  };
  assert.deepEqual(check(t, "apps/desktop", desktop, allowed), []);
  const errors = check(t, "apps/desktop", desktop, {
    ...allowed,
    "src/lib/account/browser.ts": 'import "@kipivo/auth/client";',
    "src/lib/account/server.ts": 'import "@kipivo/auth/server";',
    "src/lib/account/proxy.ts": 'import "@kipivo/auth/proxy";',
    "src/features/account/raw.ts": client,
    "src/lib/agent.ts": client,
    "src/features/account/unsafe.ts": 'import "../../lib/account/storage.js";',
    "src/main.tsx": 'await import("./lib/account/device.js");',
  });
  assert.equal(
    errors.filter((error) => error.includes("use @kipivo/auth/client/desktop")).length,
    3,
  );
  assert.equal(errors.filter((error) => error.includes("for authentication")).length, 2);
  assert.equal(errors.filter((error) => error.includes("keep credentials")).length, 2);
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
  const client = { "src/client.ts": 'export * from "./proxy.js";' };
  assert.match(check(t, "packages/auth", { name: "@kipivo/auth" }, client)[0], /server adapter/);
});

test("the browser auth client cannot expose its server adapter or the database", (t) => {
  const sources = {
    "src/server.ts": 'import "@kipivo/db/schema";',
    "src/client.ts": 'export * from "./server.js"; await import("@kipivo/db");',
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
      "src/index.ts": 'export * from "./server.js";',
      "src/web.ts": 'import "@voidmix/intl/server";',
      "src/desktop.ts": 'import "node:os";',
      "src/locale.test.ts": 'import "node:assert/strict";',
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
      "src/lib/chat.bindings.gen.ts": bridge,
      "src/main.tsx": 'import "@kipivo/ui/theme.css?url"; import "@kipivo/ui/src/theme.ts";',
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

test("only desktop adapters import Tauri, including types, re-exports and dynamic imports", (t) => {
  const desktop = { name: "desktop" };
  assert.deepEqual(
    check(t, "apps/desktop", desktop, {
      "src/lib/account.ts": 'import { openUrl } from "@tauri-apps/plugin-opener";',
      "src/features/account/use-account.ts":
        'import { nativeAccount } from "../../lib/account.js";',
    }),
    [],
  );
  const errors = check(t, "apps/desktop", desktop, {
    "src/main.tsx": 'export { invoke } from "@tauri-apps/api/core";',
    "src/features/chat/chat.tsx": 'await import("@tauri-apps/api/core");',
    "src/features/account/use-account.ts": 'import type { Channel } from "@tauri-apps/api/core";',
    "src/features/chat/hidden.ts": 'require("@tauri-apps/plugin-dialog");',
  });
  assert.equal(errors.length, 4);
  for (const error of errors) assert.match(error, /only in desktop src\/lib/);
  const exposed = check(t, "apps/desktop", desktop, {
    "src/lib/runtime.ts": 'export * from "@tauri-apps/api/core";',
    "src/lib/account.ts": 'export { invoke } from "@tauri-apps/api/core";',
  });
  assert.equal(exposed.length, 2);
  for (const error of exposed) assert.match(error, /instead of re-exporting/);
});

test("desktop adapters cannot forward native bindings through local exports", (t) => {
  const desktop = { name: "desktop" };
  const sources = {
    "src/lib/runtime.ts": 'import { invoke } from "@tauri-apps/api/core"; export { invoke };',
    "src/lib/agent.ts":
      'export { call as send }; import { invoke as call } from "@tauri-apps/api/core";',
    "src/lib/account.ts":
      'import * as core from "@tauri-apps/api/core"; export default core.invoke;',
    "src/lib/unsafe.ts":
      'import { invoke } from "@tauri-apps/api/core"; export const raw = invoke;',
    "src/lib/channel.ts":
      'import type { Channel } from "@tauri-apps/api/core"; export type { Channel };',
    "src/lib/alias.ts":
      'import * as core from "@tauri-apps/api/core"; const {invoke: call} = core; const raw = call; export {raw};',
    "src/lib/dynamic.ts": "export const bridge = (await import(`@tauri-apps/api/core`)).invoke;",
    "src/lib/default.ts": 'import { invoke } from "@tauri-apps/api/core"; export default (invoke);',
    "src/lib/namespace.ts":
      'import * as native from "@tauri-apps/api/core"; export type Channel = native.Channel;',
    "src/lib/lazy.ts": 'export type Channel = import("@tauri-apps/api/core").Channel;',
    "src/lib/group.ts":
      'const {invoke} = require("@tauri-apps/api/core"); export const api = { commands: [invoke] };',
    "src/lib/optional.ts":
      'import { invoke } from "@tauri-apps/api/core"; export const optional = isDesktop ? invoke<string> : null;',
    "src/lib/fallback.ts":
      'import { invoke } from "@tauri-apps/api/core"; export const call = mock ?? invoke;',
  };
  const errors = check(t, "apps/desktop", desktop, sources);
  assert.equal(errors.length, Object.keys(sources).length);
  for (const file of Object.keys(sources)) {
    assert.ok(
      errors.some(
        (error) =>
          error.startsWith(`apps/desktop/${file}:`) && error.includes("instead of re-exporting"),
      ),
      file,
    );
  }
  assert.deepEqual(
    check(t, "apps/desktop", desktop, {
      "src/lib/chat.bindings.gen.ts": "export const commands = {};",
      "src/lib/account.bindings.gen.ts": "export const commands = {};",
      "src/lib/agent/transport.ts":
        'import { commands } from "../chat.bindings.gen.js"; const send = () => commands.startAgent(); export { send };',
      "src/lib/runtime.ts":
        'import { isTauri } from "@tauri-apps/api/core"; export const isDesktop = isTauri();',
      "src/lib/account/storage.ts":
        'import { commands } from "../account.bindings.gen.js"; export const credentials = { load: () => commands.loadToken() };',
    }),
    [],
  );
});

test("only native adapters consume generated IPC and only generated code imports invoke", (t) => {
  const sources = {
    "src/lib/account.bindings.gen.ts": "export const commands = {};",
    "src/lib/chat.bindings.gen.ts":
      'import { invoke as call } from "@tauri-apps/api/core"; export const commands = { startAgent: () => call("start_agent") };',
    "src/lib/agent/transport.ts":
      'import { commands as api } from "../chat.bindings.gen.js"; export const leaked = api.startAgent;',
    "src/lib/account/storage.ts": 'export * from "../account.bindings.gen.js";',
    "src/main.tsx": 'import "./lib/chat.bindings.gen";',
    "src/features/chat/chat.tsx": 'await import("../../lib/chat.bindings.gen.js?raw");',
    "src/lib/account/session.ts": 'import { commands } from "../account.bindings.gen.js";',
    "src/lib/agent/other.ts": 'import { invoke as call } from "@tauri-apps/api/core";',
    "src/lib/unsafe.ts": 'import * as core from "@tauri-apps/api/core";',
    "src/lib/root.ts": 'import { core } from "@tauri-apps/api";',
    "src/lib/lazy.ts": 'await import("@tauri-apps/api/core");',
    "src/lib/legacy.ts": 'const tauri = require("@tauri-apps/api");',
  };
  const errors = check(t, "apps/desktop", { name: "desktop" }, sources);
  assert.equal(errors.filter((e) => e.includes("re-exporting")).length, 2);
  assert.equal(errors.filter((e) => e.includes("import generated bindings")).length, 3);
  assert.equal(errors.filter((e) => e.includes("raw Tauri invoke")).length, 5);
  assert.equal(errors.length, 10);
});

test("each native adapter can call only its own generated command group", (t) => {
  const errors = check(
    t,
    "apps/desktop",
    { name: "desktop" },
    {
      "src/lib/account.bindings.gen.ts": 'import { invoke } from "@tauri-apps/api/core";',
      "src/lib/chat.bindings.gen.ts": 'import { invoke } from "@tauri-apps/api/core";',
      "src/lib/webview.bindings.gen.ts": 'import { invoke } from "@tauri-apps/api/core";',
      "src/lib/agent/settings.ts":
        'import { commands } from "../webview.bindings.gen.js"; export const open = () => commands.openSettings();',
      "src/features/chat/settings.tsx":
        'import { commands } from "../../lib/webview.bindings.gen.js";',
      "src/lib/terminal.bindings.gen.ts": 'import { invoke } from "@tauri-apps/api/core";',
      "src/lib/terminal.ts":
        'import { commands } from "./terminal.bindings.gen.js"; export const open = () => commands.openTerminal();',
      "src/lib/agent/acp.ts": 'import { open } from "../terminal.js";',
      "src/features/terminal/pane.tsx":
        'import { commands } from "../../lib/terminal.bindings.gen.js";',
      "src/lib/agent.ts":
        'import { commands } from "./account.bindings.gen.js"; export const read = () => commands.loadToken();',
      "src/lib/account/storage.ts":
        'export async function stop() { return (await import("../chat.bindings.gen.js")).commands.stopReply(null); }',
      "src/lib/bindings.gen.ts": 'import { invoke } from "@tauri-apps/api/core";',
    },
  );
  assert.equal(errors.length, 6);
  assert.ok(errors.some((e) => e.includes("settings.tsx: only src/lib/agent/settings.ts")));
  assert.ok(errors.some((e) => e.includes("acp.ts: compose separate desktop features")));
  assert.ok(errors.some((e) => e.includes("pane.tsx: only src/lib/terminal.ts")));
  assert.ok(errors.some((e) => e.includes("agent.ts: only src/lib/account/storage.ts")));
  assert.ok(errors.some((e) => e.includes("storage.ts: only src/lib/agent/transport.ts")));
  assert.ok(errors.some((e) => e.includes("raw Tauri invoke")));
});

test("desktop boundaries use the resolved directory entry and extensionless imports", (t) => {
  const errors = check(
    t,
    "apps/desktop",
    { name: "desktop" },
    {
      "src/main.tsx": 'import "./features/account";',
      "src/features/account/index.ts": 'export * from "./details";',
      "src/features/account/details.tsx": "export const details = true;",
      "src/features/chat/view.tsx": 'import { details } from "../account";',
      "src/features/chat/other.ts": 'await import("../account/?raw");',
      "src/features/chat/entry.ts": 'import "../../main";',
      "src/features/chat/fragment.ts": 'import "../../main.js#panel";',
      "src/lib/agent.ts": 'export * from "../features/account";',
    },
  );
  assert.equal(errors.length, 5);
  assert.equal(errors.filter((error) => error.includes("compose separate")).length, 2);
  assert.equal(
    errors.filter((error) => error.includes("cannot import the application entry")).length,
    2,
  );
  assert.match(errors.join("\n"), /adapters cannot depend on features/);
});

test("local imports use the actual entry filename for case aliases and symlinks", (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "kipivo-entry-"));
  t.onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const entry = path.join(dir, "main.tsx");
  const alias = path.join(dir, "MAIN.tsx");
  writeFileSync(entry, "export {};");
  if (!existsSync(alias)) symlinkSync("main.tsx", alias);
  assert.equal(resolveLocalImport(path.join(dir, "view.ts"), "./MAIN"), realpathSync.native(entry));
});

test("desktop features compose at the root and cannot reach into each other's native adapters", (t) => {
  const desktop = { name: "desktop" };
  assert.deepEqual(
    check(t, "apps/desktop", desktop, {
      "src/lib/runtime.ts": "export {};",
      "src/main.tsx":
        'import "./features/chat/chat.js"; import "./features/account/desktop-account.js";',
      "src/features/chat/use-chat.ts":
        'import "../../lib/agent.js"; import "../../lib/runtime.js";',
      "src/lib/account.ts": 'import "./runtime.js";',
    }),
    [],
  );
  const errors = check(t, "apps/desktop", desktop, {
    "src/main.tsx": "export {};",
    "src/lib/agent.ts": 'export * from "../features/chat/use-chat.js";',
    "src/features/chat/chat.tsx": 'import "../account/desktop-account.js";',
    "src/features/account/use-account.ts": 'await import("../../lib/agent.js?raw");',
    "src/lib/agent/bridge.ts": 'import "../account.js";',
    "src/lib/index.ts": 'export * from "./account.js";',
    "src/features/chat/entry.ts": 'import "../../main.js";',
  });
  assert.equal(errors.length, 6);
  assert.equal(errors.filter((error) => error.includes("compose separate")).length, 4);
  assert.match(errors.join("\n"), /adapters cannot depend on features/);
  assert.match(errors.join("\n"), /cannot import the application entry/);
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

test("only the CLI and daemon can consume the agent's local entry, without exposing the runner or kernel", (t) => {
  const dependencies = { "@kipivo/agent": "workspace:*" };
  const cli = { name: "cli", dependencies };
  const packages = {
    "packages/agent": { name: "@kipivo/agent", exports: { "./local": "./src/local.ts" } },
  };
  const local = { "src/index.ts": 'await import("@kipivo/agent/local");' };
  assert.deepEqual(check(t, "apps/cli", cli, local, packages), []);
  assert.deepEqual(
    check(t, "packages/daemon", { name: "@kipivo/daemon", dependencies }, local, packages),
    [],
  );
  const privateEntry = check(
    t,
    "apps/cli",
    cli,
    { "src/index.ts": 'import "@kipivo/agent/kernel";' },
    packages,
  );
  assert.match(privateEntry.join("\n"), /use @kipivo\/agent\/local/);
  for (const name of ["desktop", "web"]) {
    const errors = check(t, "apps/" + name, { name, dependencies }, local, packages);
    assert.match(errors.join("\n"), /forbidden dependency "@kipivo\/agent"/);
  }
});

test("background task clients cannot import Node sockets or the service's scheduler", (t) => {
  const commands = { "src/tasks.ts": 'import "@kipivo/link";' };
  const client = { name: "@kipivo/client", dependencies: { "@kipivo/link": "workspace:*" } };
  assert.ok(check(t, "packages/client", client, commands).length > 0);
  const desktop = {
    name: "desktop",
    dependencies: { "@kipivo/daemon": "workspace:*", "@kipivo/core": "workspace:*" },
  };
  const errors = check(t, "apps/desktop", desktop);
  assert.equal(errors.filter((e) => e.includes("forbidden dependency")).length, 2);
  const link = { name: "@kipivo/link", dependencies: { "@kipivo/protocol": "workspace:*" } };
  assert.deepEqual(
    check(t, "packages/link", link, {
      "src/index.ts": 'import "node:net"; import "@kipivo/protocol/tasks";',
    }),
    [],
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
      export * from "../../core/src/index.js";
      export { readFile } from "fs";
      // import "node:child_process";
    `,
      "src/index.test.ts": 'import { test } from "vitest"; import "node:assert/strict";',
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

test("new desktop adapters are private to their feature unless explicitly shared", (t) => {
  const errors = check(
    t,
    "apps/desktop",
    { name: "desktop" },
    {
      "src/lib/projects.ts": 'import "./runtime.js";',
      "src/lib/projects/helpers.ts": 'import "../projects.js";',
      "src/features/projects/list.ts": 'import "../../lib/projects.js";',
      "src/features/chat/view.ts": 'import "../../lib/projects.js";',
      "src/lib/account.ts": 'export * from "./projects/helpers.js";',
      "src/lib/runtime.ts": 'export * from "./projects.js";',
    },
  );
  assert.equal(errors.length, 3);
  for (const error of errors) assert.match(error, /compose separate/);
});

test("browser helpers cannot forward server code through aliases, barrels or symlinks", (t) => {
  for (const unit of ["auth", "i18n"]) {
    const errors = check(
      t,
      "packages/" + unit,
      { name: "@kipivo/" + unit },
      {
        "src/server.ts": 'import "node:net";',
        "src/alias.ts": { link: "server.ts" },
        "src/client.ts": 'import "./alias.js?raw"; export * from "./helper.js";',
        "src/helper.ts": 'export * from "./server.js#entry"; import "node:crypto";',
      },
    );
    assert.equal(errors.length, 3);
    assert.equal(errors.filter((error) => error.includes("server adapter")).length, 2);
    assert.match(errors.join("\n"), /runtime-specific import "node:crypto"/);
  }
});

test("web browser modules only cross the server boundary at the two named route imports", (t) => {
  const routes = {
    "src/server/locale.server.ts": 'import "@tanstack/react-start/server";',
    "src/server/api-proxy.server.ts": 'import "node:net";',
    "src/server/private.ts": 'export * from "./locale.server.js";',
    "src/routes/__root.tsx": 'import { readRequestLocale } from "../server/locale.server.js";',
    "src/routes/api.$.ts": 'import { proxyToApi } from "../server/api-proxy.server.js";',
  };
  assert.deepEqual(check(t, "apps/web", { name: "web" }, routes), []);
  const errors = check(
    t,
    "apps/web",
    { name: "web" },
    {
      ...routes,
      "src/routes/__root.tsx": 'export { readRequestLocale } from "../server/locale.server.js";',
      "src/routes/api.$.ts": 'import { extra } from "../server/api-proxy.server.js";',
      "src/routes/other.ts": 'export * from "../server/api-proxy.server.js";',
      "src/features/account/card.tsx": 'import "../../server/private";',
      "src/features/account/client.ts": 'await import("../../server/locale.server.js?url");',
      "src/lib/helper.ts":
        'import "@tanstack/react-start/server"; export * from "./hidden.server.mts";',
    },
  );
  assert.equal(errors.length, 7);
  assert.equal(errors.filter((error) => error.includes("server adapter")).length, 6);
  assert.match(errors.join("\n"), /runtime-specific import "@tanstack\/react-start\/server"/);
});

test("approved web imports stay inside their server handlers even through a local alias", (t) => {
  const routes = {
    "src/server/locale.server.ts": "export function readRequestLocale() {}",
    "src/server/api-proxy.server.ts": "export function proxyToApi() {}",
    "src/routes/__root.tsx": `
      import { readRequestLocale as read } from "../server/locale.server.js";
      const locale = createServerFn().handler(() => read());
    `,
    "src/routes/api.$.ts": `
      import { proxyToApi as proxy } from "../server/api-proxy.server.js";
      export const Route = createFileRoute("/api/$")({
        server: { handlers: { GET: ({ request }) => proxy(request) } }
      });
    `,
  };
  assert.deepEqual(check(t, "apps/web", { name: "web" }, routes), []);
  const errors = check(
    t,
    "apps/web",
    { name: "web" },
    {
      ...routes,
      "src/routes/__root.tsx": routes["src/routes/__root.tsx"] + "export { read };",
      "src/routes/api.$.ts":
        routes["src/routes/api.$.ts"] + "const browser = () => proxy(request);",
    },
  );
  assert.equal(errors.length, 2);
  for (const error of errors) assert.match(error, /server adapter/);
});

test("chat views and the entry cannot access an agent stream or protocol directly", (t) => {
  const errors = check(
    t,
    "apps/desktop",
    { name: "desktop" },
    {
      "src/lib/agent.ts": 'import "./agent/transport.js";',
      "src/lib/agent/transport.ts": "export const pipe = {};",
      "src/lib/agent/acp.ts": 'import "./transport.js";',
      "src/main.tsx": 'import "./lib/agent/acp";',
      "src/features/chat/view.tsx": 'import "../../lib/agent/transport.js";',
    },
  );
  assert.equal(errors.length, 2);
  assert.ok(errors.every((error) => error.includes("inside the desktop agent adapter")));
});

test("the local runtime owns the Pi SDK and stays out of renderer bundles", (t) => {
  const imports = {
    "src/kernel.ts":
      'import { Agent } from "@earendil-works/pi-agent-core"; import { streamSimple } from "@earendil-works/pi-ai/api/openai-completions"; import { obj } from "@earendil-works/pi-schema";',
  };
  const manifest = { name: "@kipivo/agent" };
  assert.deepEqual(check(t, "packages/agent", manifest, imports), []);
  const desktop = check(
    t,
    "apps/desktop",
    { name: "desktop", dependencies: { "@kipivo/agent": "workspace:*" } },
    imports,
    { "packages/agent": manifest },
  );
  assert.match(desktop.join("\n"), /forbidden dependency "@kipivo\/agent"/);
  assert.equal(desktop.filter((message) => message.includes("runtime-specific import")).length, 3);
  assert.match(
    check(t, "packages/agent", { ...manifest, dependencies: { "@kipivo/ui": "workspace:*" } }).join(
      "\n",
    ),
    /forbidden dependency/,
  );
});
