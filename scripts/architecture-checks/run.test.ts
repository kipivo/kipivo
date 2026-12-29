import assert from "node:assert/strict";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "vitest";
import { checkWorkspaceArchitecture } from "./run.js";

type Files = Record<string, string | object>;

function writeFiles(root: string, files: Files) {
  for (const [relative, content] of Object.entries(files)) {
    const file = path.join(root, relative);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, typeof content === "string" ? content : JSON.stringify(content, null, 2));
  }
}

function check(t: TestContext, unit: string, manifest: object, sources: Files = {}) {
  const root = mkdtempSync(path.join(tmpdir(), "kipivo-arch-"));
  t.onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const files: Files = { [`${unit}/package.json`]: manifest };
  for (const [relative, content] of Object.entries(sources)) {
    files[`${unit}/${relative}`] = content;
  }
  writeFiles(root, files);
  return checkWorkspaceArchitecture(root);
}

test("workspace passes architecture checks", () => {
  assert.deepEqual(checkWorkspaceArchitecture(path.resolve(import.meta.dirname, "../..")), []);
});

test("only locale adapters can import their own root catalogs and common labels", (t) => {
  const catalog = (prefix: string, file: string) =>
    `import labels from "${prefix}locales/zh-CN/${file}.json" with { type: "json" };`;
  for (const [unit, name, file, prefix, own, other] of [
    ["apps/desktop", "desktop", "src/i18n/index.ts", "../../../../", "desktop", "web"],
    ["packages/i18n", "@kipivo/i18n", "src/catalog.ts", "../../../", "web", "desktop"],
  ] as const) {
    for (const source of ["common", own]) {
      assert.deepEqual(check(t, unit, { name }, { [file]: catalog(prefix, source) }), []);
    }
    for (const source of [other, "native", "unknown"]) {
      assert.match(
        check(t, unit, { name }, { [file]: catalog(prefix, source) }).join("\n"),
        /use a public package entry/,
      );
    }
    assert.match(
      check(t, unit, { name }, { "src/view.ts": catalog("../../../", own) }).join("\n"),
      /use a public package entry/,
    );
  }
  assert.match(
    check(
      t,
      "apps/web",
      { name: "web" },
      { "src/catalog.ts": catalog("../../../", "common") },
    ).join("\n"),
    /use a public package entry/,
  );
});

test("Rust boundaries include target, test, renamed and feature dependencies", (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "kipivo-crates-"));
  t.onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  for (const dir of [
    "",
    "crates/core/",
    "crates/analysis/",
    "crates/git/",
    "crates/security/",
    "crates/agent/",
    "crates/cli/",
  ]) {
    const file = dir + "Cargo.toml";
    writeFiles(root, {
      [file]: readFileSync(path.resolve(import.meta.dirname, "../..", file), "utf8"),
    });
  }
  assert.deepEqual(checkWorkspaceArchitecture(root), []);
  appendFileSync(path.join(root, "Cargo.toml"), '\n[package]\nname = "another-helper"\n');
  const append = (name: string, text: string) =>
    appendFileSync(path.join(root, "crates", name, "Cargo.toml"), "\n" + text + "\n");
  append("analysis", "[target.'cfg(windows)'.dev-dependencies]\nkipivo-git.workspace = true");
  append(
    "git",
    '[build-dependencies]\nother = { package = "kipivo-analysis", path = "../analysis" }',
  );
  append("git", '[dev-dependencies]\nkipivo-security = {workspace = true, features = ["sandbox"]}');
  append("security", 'default = ["sandbox"]\n[dependencies]\nkipivo-analysis.workspace = true');
  writeFiles(root, { "crates/git/src/bin/extra.rs": "fn main() {}" });
  const failures = checkWorkspaceArchitecture(root).join("\n");
  assert.match(failures, /Cargo.toml: keep the workspace root virtual/);
  assert.match(failures, /analysis\/Cargo.toml: forbidden Rust dependency kipivo-git/);
  assert.match(failures, /security\/Cargo.toml: forbidden Rust dependency kipivo-analysis/);
  assert.match(failures, /inherit dependency other by name/);
  assert.match(failures, /only kipivo-core may enable the sandbox/);
  assert.match(failures, /sandbox execution must remain opt-in/);
  assert.match(
    failures,
    /only crates\/core\/src\/main\.rs or crates\/cli\/src\/main\.rs may ship a binary/,
  );
  rmSync(path.join(root, "Cargo.toml"));
  assert.match(checkWorkspaceArchitecture(root).join("\n"), /missing Cargo workspace manifest/);
});

test("Rust ADR-0012 agent and cli crates enforce layering and binary boundaries", (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "kipivo-crates-adr0012-"));
  t.onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  for (const dir of [
    "",
    "crates/core/",
    "crates/analysis/",
    "crates/git/",
    "crates/security/",
    "crates/agent/",
    "crates/cli/",
  ]) {
    const file = dir + "Cargo.toml";
    writeFiles(root, {
      [file]: readFileSync(path.resolve(import.meta.dirname, "../..", file), "utf8"),
    });
  }
  writeFiles(root, { "crates/cli/src/main.rs": "fn main() {}\n" });
  assert.deepEqual(checkWorkspaceArchitecture(root), []);

  // agent cannot ship a binary or depend on core; cli cannot bypass core to depend on analysis
  writeFiles(root, { "crates/agent/src/main.rs": "fn main() {}\n" });
  appendFileSync(path.join(root, "crates/agent/Cargo.toml"), "kipivo-core.workspace = true\n");
  appendFileSync(path.join(root, "crates/cli/Cargo.toml"), "kipivo-analysis.workspace = true\n");
  appendFileSync(
    path.join(root, "crates/cli/Cargo.toml"),
    'kipivo-security = { workspace = true, features = ["sandbox"] }\n',
  );
  const failures = checkWorkspaceArchitecture(root).join("\n");
  assert.match(failures, /agent\/Cargo\.toml: only crates\/core\/src\/main\.rs or crates\/cli/);
  assert.match(failures, /agent\/Cargo\.toml: forbidden Rust dependency kipivo-core/);
  assert.match(failures, /cli\/Cargo\.toml: forbidden Rust dependency kipivo-analysis/);
  assert.match(failures, /cli\/Cargo\.toml: forbidden Rust dependency kipivo-security/);
  assert.match(failures, /cli\/Cargo\.toml: only kipivo-core may enable the sandbox/);

  const manifest = path.join(root, "Cargo.toml");
  const missingAgent = readFileSync(manifest, "utf8").replace('"crates/agent",', "");
  writeFileSync(manifest, missingAgent);
  rmSync(path.join(root, "crates/agent"), { recursive: true });
  assert.match(checkWorkspaceArchitecture(root).join("\n"), /register the Rust workspace members/);
});

test("enforces package naming and allowed dependencies", (t) => {
  const errors = check(t, "apps/web", {
    name: "wrong",
    dependencies: { "@kipivo/db": "workspace:*" },
  });
  assert(errors.some((e) => e.includes('expected name "web"')));
  assert(errors.some((e) => e.includes('forbidden dependency "@kipivo/db"')));
});

test.for(["web", "docs"])("service configuration stays on the %s server", (name, t) => {
  const manifest = { name, dependencies: { "@kipivo/config": "workspace:*" } };
  const errors = check(t, "apps/" + name, manifest, {
    "src/server/proxy.ts": 'import "@kipivo/config/services";',
    "src/routes/home.tsx": 'import "@kipivo/config/services";',
  });
  assert.equal(errors.length, 1);
  assert.match(errors[0]!, /routes\/home\.tsx.*@kipivo\/config/);
});

test.for(["web", "docs"])(
  "only the %s version GET handler may read deployment settings",
  (name, t) => {
    function checkVersion(handler: string) {
      return check(
        t,
        "apps/" + name,
        { name },
        {
          "src/server/version.server.ts":
            "export function readVersion() { return Response.json({version:null}); }",
          "src/routes/version.ts":
            'import {readVersion} from "../server/version.server.js"; export const Route = createFileRoute("/version")({' +
            handler +
            "});",
        },
      );
    }
    const get = "server:{handlers:{GET:()=>readVersion()}}";
    assert.deepEqual(checkVersion(get), []);
    for (const handler of [
      get + ",component:()=>readVersion()",
      "server:{handlers:{POST:()=>readVersion()}}",
    ]) {
      assert.ok(checkVersion(handler).some((issue) => issue.includes("keep the server adapter")));
    }
  },
);

test("blocks server and agent imports inside desktop WebView code", (t) => {
  const errors = check(
    t,
    "apps/desktop",
    { name: "desktop" },
    {
      "src/bad-node.ts": 'import { readFile } from "node:fs/promises";\nexport { readFile };',
      "src/bad-agent.ts": 'import "@kipivo/agent/worker";',
      "src/bad-lazy.ts": 'void import("@kipivo/agent/worker?raw");',
      "src/bad-path.ts": 'import "../../../packages/auth/src/server.js";',
      "src/bad-pi.ts": 'import "@earendil-works/pi-ai/api/openai-completions";',
      "src/bad-tauri.ts": 'import { invoke } from "@tauri-apps/api/core";\nexport { invoke };',
    },
  );
  assert(errors.some((e) => e.includes("src/bad-node.ts") && e.includes("runtime-specific")));
  for (const file of ["bad-agent", "bad-lazy", "bad-pi"]) {
    assert(errors.some((e) => e.includes(file) && e.includes("runtime-specific")));
  }
  assert(errors.some((e) => e.includes("bad-path") && e.includes("public package entry")));
  assert(errors.some((e) => e.includes("src/bad-tauri.ts") && e.includes("Tauri imports")));
});

test("blocks forbidden server imports inside web browser code and requires public entries", (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "kipivo-arch-"));
  t.onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  writeFiles(root, {
    "packages/auth/package.json": {
      name: "@kipivo/auth",
      exports: { "./client": "./src/client.ts", "./server": "./src/server.ts" },
    },
    "apps/web/package.json": {
      name: "web",
      dependencies: { "@kipivo/auth": "workspace:*" },
    },
    "apps/web/src/page.tsx": 'import { auth } from "@kipivo/auth/server";\nexport { auth };',
    "apps/web/src/escape.tsx": 'import x from "../../api/src/index.js";\nexport { x };',
  });
  const errors = checkWorkspaceArchitecture(root);
  assert(errors.some((e) => e.includes("use @kipivo/auth/client")));
  assert(errors.some((e) => e.includes("use a public package entry")));
});

test("keeps the RPC client independent of server procedures and credentials", (t) => {
  const errors = check(
    t,
    "packages/rpc",
    {
      name: "@kipivo/rpc",
      dependencies: { "@kipivo/auth": "workspace:*", "@kipivo/db": "workspace:*" },
    },
    {
      "src/client.ts": 'export * from "./server.js"; import "./server/base.js";',
      "src/paths.ts":
        'import "@kipivo/db"; import "@kipivo/auth/server"; import "@orpc/server/fetch";',
      "src/server.ts": 'import "./server/base.js";',
      "src/server/base.ts":
        'import "node:crypto"; import "@kipivo/auth/server"; import "@kipivo/db";',
    },
  );
  assert.equal(errors.filter((e) => e.includes("client.ts: keep the server adapter")).length, 2);
  for (const spec of ["@kipivo/db", "@kipivo/auth/server", "@orpc/server/fetch"]) {
    assert(errors.some((e) => e.includes(`paths.ts: runtime-specific import "${spec}"`)));
  }
  assert.equal(errors.length, 5);
});

test("requires the client entry for Web and the server entry for the API", (t) => {
  for (const [name, entry, other] of [
    ["web", "client", "server"],
    ["api", "server", "client"],
  ]) {
    const errors = check(
      t,
      `apps/${name}`,
      { name, dependencies: { "@kipivo/rpc": "workspace:*" } },
      {
        "src/ok.ts": `import "@kipivo/rpc/${entry}";`,
        "src/bad.ts": `import "@kipivo/rpc/${other}";`,
      },
    );
    assert(!errors.some((e) => e.includes("ok.ts")));
    assert(errors.some((e) => e.includes(`bad.ts: use @kipivo/rpc/${entry}`)));
  }
});

test("keeps script-only CLI libraries restricted to workspace and desktop devDependencies", (t) => {
  const errors = check(
    t,
    "apps/web",
    { name: "web", devDependencies: { citty: "catalog:dev", "smol-toml": "catalog:dev" } },
    {
      "src/bad-cli.ts": 'import { defineCommand } from "citty";\nexport { defineCommand };',
      "src/bad-toml.ts": 'import { parse } from "smol-toml";\nexport { parse };',
    },
  );
  assert(errors.some((e) => e.includes('keep "citty" limited to root/desktop')));
  assert(errors.some((e) => e.includes('keep "smol-toml" limited to root/desktop')));
  assert(errors.some((e) => e.includes('keep "citty" inside workspace/desktop scripts')));
  assert(errors.some((e) => e.includes('keep "smol-toml" inside workspace/desktop scripts')));
});

test("detects intra-package circular imports and enforces fine-grained layering rules", (t) => {
  const desktopErrors = check(
    t,
    "apps/desktop",
    { name: "desktop" },
    {
      "src/shared/a.ts": 'import { b } from "./b.js";\nexport const a = b;',
      "src/shared/b.ts": 'import { a } from "./a.js";\nexport const b = a;',
      "src/shared/bad.ts": 'import { f } from "../features/x.js";\nexport const bad = f;',
      "src/features/x.ts": "export const f = 1;",
    },
  );
  assert(desktopErrors.some((e) => e.includes("circular module import")));
  assert(
    desktopErrors.some(
      (e) => e.includes("src/shared/bad.ts") && e.includes("forbidden local import"),
    ),
  );
});

test("enforces complete workspace manifest closure in pruned Dockerfiles", (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "kipivo-arch-"));
  t.onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  writeFiles(root, {
    "packages/protocol/package.json": { name: "@kipivo/protocol" },
    "packages/rpc/package.json": {
      name: "@kipivo/rpc",
      dependencies: { "@kipivo/protocol": "workspace:*" },
    },
    "apps/web/package.json": { name: "web", dependencies: { "@kipivo/rpc": "workspace:*" } },
    "docker/Dockerfile.web": [
      "FROM oven/bun:1.5.0-slim AS build",
      "COPY package.json bun.lock ./",
      "COPY packages/rpc/package.json packages/rpc/package.json",
      "COPY apps/web/package.json apps/web/package.json",
      "RUN bun install --frozen-lockfile --ignore-scripts",
      "COPY apps/web apps/web",
    ].join("\n"),
  });
  const errors = checkWorkspaceArchitecture(root);
  assert(
    errors.some(
      (e) =>
        e.includes("docker/Dockerfile.web") &&
        e.includes('pruned workspace "packages/rpc" requires "packages/protocol/package.json"'),
    ),
  );
});
