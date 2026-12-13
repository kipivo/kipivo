import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { validDesktopProfile, userStateDir } from "./commands/auth.js";
import { runCli } from "./cli-runner.js";
import { DETACH_BYTE } from "./commands/pty-attach.js";
import { createLocalUdsClient, readDaemonDiscovery } from "./uds-client.js";

const CLI_ENTRY = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "index.js");

test("kipivo serve boots lazy daemon over UDS and serves authenticated oRPC requests from LocalUdsClient", async () => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "kipivo-cli-uds-"));
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "cli-repo-"));
  const profile = userStateDir(stateDir, "cli");
  fs.mkdirSync(profile, { recursive: true });
  fs.writeFileSync(path.join(stateDir, "active-user.json"), JSON.stringify(path.basename(profile)));
  const authPath = path.join(profile, "auth.json");
  fs.writeFileSync(
    authPath,
    JSON.stringify({
      user: { id: "cli" },
      verifiedAt: Date.now(),
      accessToken: "test",
      expiresAt: new Date(Date.now() + 3600000).toISOString(),
    }),
  );
  const child = spawn(process.execPath, [CLI_ENTRY, "serve", "--state-dir", stateDir], {
    stdio: ["ignore", "pipe", "pipe"],
  });

  try {
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(new Error("Timed out waiting for kipivo serve")),
        5000,
      );
      let stdout = "";
      child.stdout.on("data", (chunk: Buffer) => {
        stdout += chunk.toString("utf8");
        if (stdout.includes('"listening"')) {
          clearTimeout(timeout);
          resolve();
        }
      });
      child.once("exit", (code) => {
        clearTimeout(timeout);
        reject(new Error(`kipivo serve exited early with code ${String(code)}`));
      });
    });

    const discovery = readDaemonDiscovery(profile);
    assert.equal(fs.existsSync(discovery.socketPath), true);

    const client = createLocalUdsClient({
      socketPath: discovery.socketPath,
      token: discovery.token,
    });

    const health = await client.health();
    assert.equal(health.status, "ok");

    const hello = await client.hello({
      protocolVersion: 1,
      minSupportedVersion: 1,
      clientKind: "local",
      clientName: "kipivo-cli",
      clientVersion: "0.0.1-canary.0",
    });
    assert.equal(hello.protocolVersion, 1);
    assert.equal(hello.capabilities.includes("pty:write"), true);

    const ws = await client.workspaces.create({ name: "CLI Workspace" });
    assert.equal(ws.name, "CLI Workspace");

    const list = await client.workspaces.list();
    assert.equal(list.length, 1);

    // Phase 3: Online backup + verify + workspace export + diagnostic bundle over UDS oRPC
    const backup = await client.backup.create();
    assert.equal(fs.existsSync(backup.backupPath), true);
    assert.equal(fs.existsSync(backup.manifestPath), true);

    const verification = await client.backup.verify({ backupDbPath: backup.backupPath });
    assert.equal(verification.ok, true);
    assert.equal(verification.integrityCheck, "ok");

    const exported = await client.backup.exportWorkspace({ workspaceId: ws.id });
    assert.equal(fs.existsSync(exported.exportPath), true);

    const imported = await client.backup.importWorkspace({
      inputPath: exported.exportPath,
      targetWorkspaceId: "ws_restored_copy",
    });
    assert.equal(imported.workspaceId, "ws_restored_copy");

    const listAfterImport = await client.workspaces.list();
    assert.equal(listAfterImport.length, 2);

    const diag = await client.diagnostics.export();
    assert.equal(fs.existsSync(diag.bundlePath), true);
    assert.equal(diag.workspaceCount, 2);

    // Full CLI subcommand runner exercise (task, run, review, pty, goals, memory, routines, NDJSON events)
    const execCli = async (args: string[]): Promise<string> => {
      const lines: string[] = [];
      await runCli([...args, "--state-dir", stateDir], {
        stdout: (line) => lines.push(line),
        stderr: () => {},
      });
      return lines.join("\n");
    };

    fs.unlinkSync(authPath);
    await assert.rejects(execCli(["workspaces"]), /auth login/);
    await assert.rejects(execCli(["status", "--host", "wss://example.invalid"]), /auth login/);
    fs.writeFileSync(
      authPath,
      JSON.stringify({
        verifiedAt: Date.now(),
        user: { id: "cli" },
        accessToken: "fake",
        expiresAt: new Date(Date.now() + 7 * 86400000).toISOString(),
      }),
    );
    const proj = JSON.parse(
      await execCli([
        "projects",
        "register",
        "--workspace",
        ws.id,
        "--name",
        "demo",
        "--kind",
        "directory",
        "--root",
        repo,
      ]),
    ) as { id: string };
    assert.ok(proj.id.startsWith("proj_"));

    const taskOut = JSON.parse(
      await execCli([
        "task",
        "create",
        "--workspace",
        ws.id,
        "--project",
        proj.id,
        "--prompt",
        "Build CLI review workflow",
      ]),
    ) as { ok: boolean; data: { taskId: string } };
    assert.equal(taskOut.ok, true);

    const runOut = JSON.parse(
      await execCli([
        "run",
        "start",
        "--workspace",
        ws.id,
        "--task",
        taskOut.data.taskId,
        "--worktree-only",
      ]),
    ) as { ok: boolean; data: { runId: string } };
    assert.equal(runOut.ok, true);

    const revAdd = JSON.parse(
      await execCli([
        "review",
        "comment",
        "--workspace",
        ws.id,
        "--run",
        runOut.data.runId,
        "--file",
        "src/index.ts",
        "--line-start",
        "10",
        "--line-end",
        "14",
        "--body",
        "Handle empty input gracefully",
        "--steer",
      ]),
    ) as { ok: boolean; data: { commentId: string; steered: boolean } };
    assert.equal(revAdd.ok, true);
    assert.equal(revAdd.data.steered, true);

    const revList = JSON.parse(
      await execCli(["review", "list", "--run", runOut.data.runId]),
    ) as Array<{ id: string; status: string }>;
    assert.equal(revList.length, 1);
    assert.equal(revList[0]?.status, "open");

    const revResolve = JSON.parse(
      await execCli([
        "review",
        "resolve",
        "--workspace",
        ws.id,
        "--comment",
        revAdd.data.commentId,
      ]),
    ) as { ok: boolean; data: { status: string } };
    assert.equal(revResolve.ok, true);
    assert.equal(revResolve.data.status, "resolved");

    const ptyOpen = JSON.parse(
      await execCli(["pty", "open", "--workspace", ws.id, "--project", proj.id]),
    ) as { ok: boolean; data: { ptyId: string } };
    assert.equal(ptyOpen.ok, true);
    const ptySnap = JSON.parse(await execCli(["pty", "snapshot", "--pty", ptyOpen.data.ptyId])) as {
      ptyId: string;
    };
    assert.equal(ptySnap.ptyId, ptyOpen.data.ptyId);
    const ptyClose = JSON.parse(
      await execCli(["pty", "close", "--workspace", ws.id, "--pty", ptyOpen.data.ptyId]),
    ) as { ok: boolean };
    assert.equal(ptyClose.ok, true);

    const goal = JSON.parse(
      await execCli(["goals", "create", "--workspace", ws.id, "--title", "Ship GA"]),
    ) as { goalId: string };
    assert.ok(goal.goalId);
    const mem = JSON.parse(
      await execCli([
        "memory",
        "record",
        "--workspace",
        ws.id,
        "--key",
        "cli.format",
        "--value",
        "ndjson",
      ]),
    ) as { key: string };
    assert.equal(mem.key, "cli.format");
    const routine = JSON.parse(
      await execCli([
        "routines",
        "create",
        "--workspace",
        ws.id,
        "--name",
        "nightly-check",
        "--prompt",
        "Check CI",
        "--interval",
        "3600",
      ]),
    ) as { routineId: string };
    assert.ok(routine.routineId);

    const ndjsonEvents = await execCli(["events", "--workspace", ws.id, "--json"]);
    const eventLines = ndjsonEvents
      .split("\n")
      .filter((line) => line.trim().length > 0)
      .map((line) => JSON.parse(line) as { kind: string });
    assert.equal(
      eventLines.some((e) => e.kind === "review.comment.added"),
      true,
    );
    assert.equal(
      eventLines.some((e) => e.kind === "run.steered"),
      true,
    );

    // Wave 2: Live UDS SSE streaming (`kipivo events --follow`) + interactive `kipivo pty attach` detach
    const followAbort = new AbortController();
    const followedLines: string[] = [];
    const followPromise = runCli(
      ["events", "--workspace", ws.id, "--follow", "--state-dir", stateDir],
      {
        stdout(line) {
          followedLines.push(line);
          if (followedLines.length >= 1) {
            followAbort.abort();
          }
        },
        stderr: () => {},
        signal: followAbort.signal,
      },
    );
    await followPromise;
    assert.equal(followedLines.length >= 1, true);

    const mockStdin = new PassThrough();
    const attachOutputs: string[] = [];
    const attachPromise = runCli(
      [
        "pty",
        "attach",
        "--workspace",
        ws.id,
        "--pty",
        "pty_demo_attach",
        "--json",
        "--state-dir",
        stateDir,
      ],
      {
        stdout: (line) => attachOutputs.push(line),
        stderr: () => {},
        stdin: mockStdin,
      },
    );
    // Send Ctrl-] (0x1d) to cleanly detach without killing remote PTY
    setTimeout(() => {
      mockStdin.write(Buffer.from([DETACH_BYTE]));
    }, 80);
    await attachPromise;
    const attachSummary = JSON.parse(attachOutputs[attachOutputs.length - 1] ?? "{}") as {
      detached?: boolean;
    };
    assert.equal(attachSummary.detached, true);

    const shutdown = await client.daemon.shutdown({ reason: "cli test complete" });
    assert.equal(shutdown.ok, true);

    await new Promise<void>((resolve) => {
      child.once("exit", () => resolve());
    });
  } finally {
    if (child.exitCode === null) {
      child.kill("SIGTERM");
    }
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test("Wave 2 CLI commands: auth PKCE login/status/logout, doctor, secrets vault, host pairing, and mcp registry", async () => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "kipivo-cli-wave2-"));
  try {
    const exec = async (args: string[], extra: Partial<Parameters<typeof runCli>[1]> = {}) => {
      const out: string[] = [];
      await runCli([...args, "--state-dir", stateDir], {
        stdout: (line) => out.push(line),
        stderr: () => {},
        ...extra,
      });
      return out.join("\n");
    };

    // 1. kipivo auth login (RFC 8252 loopback callback + PKCE exchange + 0600 auth.json)
    let registrations = 0;
    const captured: { body?: Record<string, unknown> } = {};
    const loginOut = await exec(["auth", "login", "--json"], {
      authHooks: {
        openBrowser(url) {
          const parsed = new URL(url);
          const redirectUri = parsed.searchParams.get("redirect_uri")!;
          const state = parsed.searchParams.get("state")!;
          const cb = new URL(redirectUri);
          cb.searchParams.set("code", "cli_code_12345");
          cb.searchParams.set("state", state);
          void fetch(cb.toString());
        },
        async fetchImpl(input, init) {
          const url = typeof input === "string" ? input : input.toString();
          if (url.endsWith("/api/auth/native/exchange")) {
            captured.body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
            return new Response(
              JSON.stringify({
                accessToken: "cli_tok_super_secret",
                expiresAt: new Date(Date.now() + 3600_000).toISOString(),
                user: {
                  id: "usr_cli_1",
                  email: "cli@kipivo.dev",
                  name: "CLI User",
                  emailVerified: true,
                  createdAt: new Date().toISOString(),
                },
              }),
              { status: 200, headers: { "content-type": "application/json" } },
            );
          }
          if (url.endsWith("/api/auth/devices")) {
            registrations++;
            return new Response(JSON.stringify({ deviceId: "dev_cli_1" }), { status: 200 });
          }
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        },
      },
    });
    const loginJson = JSON.parse(loginOut) as { authenticated: boolean; user: { email: string } };
    assert.equal(registrations, 0);
    assert.equal(loginJson.authenticated, true);
    assert.equal(loginJson.user.email, "cli@kipivo.dev");
    assert.equal(captured.body?.surface, "cli");
    if (process.platform !== "win32") {
      const mode =
        fs.statSync(path.join(userStateDir(stateDir, "usr_cli_1"), "auth.json")).mode & 0o777;
      assert.equal(mode, 0o600);
    }

    const statusJson = JSON.parse(await exec(["auth", "status", "--json"])) as {
      authenticated: boolean;
      user: { email: string };
    };
    assert.equal(statusJson.authenticated, true);
    assert.equal(statusJson.user.email, "cli@kipivo.dev");

    // 2. kipivo doctor --json
    const doctor = JSON.parse(await exec(["doctor", "--json"])) as {
      checks: Array<{ name: string; ok: boolean }>;
    };
    assert.equal(
      doctor.checks.some((c) => c.name === "node_sqlite_fts5" && c.ok),
      true,
    );

    // 3. kipivo secrets set/list/delete (never echoes secret value)
    const setOut = await exec([
      "secrets",
      "set",
      "--key",
      "openai.api_key",
      "--value",
      "sk-never-print-me",
      "--json",
    ]);
    assert.equal(setOut.includes("sk-never-print-me"), false);
    const listOut = await exec(["secrets", "list", "--json"]);
    assert.equal(listOut.includes("sk-never-print-me"), false);
    assert.deepEqual(JSON.parse(listOut), { keys: ["openai.api_key"] });
    const delOut = JSON.parse(
      await exec(["secrets", "delete", "--key", "openai.api_key", "--json"]),
    ) as {
      deleted: boolean;
    };
    assert.equal(delOut.deleted, true);

    // 4. kipivo host pair/add/list/use/revoke
    const pairJson = JSON.parse(
      await exec(["host", "pair", "--host-id", "host_mac_studio", "--json"]),
    ) as {
      qrUri: string;
      asciiQr: string;
    };
    assert.ok(pairJson.qrUri.startsWith("kipivo://pair?"));
    assert.ok(pairJson.asciiQr.includes("██"));

    await exec([
      "host",
      "add",
      "--host-id",
      "host_mac_studio",
      "--url",
      "http://127.0.0.1:3001/api/relay",
      "--pubkey",
      "dGVzdHB1YmtleQ==",
      "--json",
    ]);
    const hosts = JSON.parse(await exec(["host", "list", "--json"])) as {
      activeHostId: string;
      hosts: Array<{ hostId: string }>;
    };
    assert.equal(hosts.activeHostId, "host_mac_studio");
    await exec(["host", "use", "host_mac_studio", "--json"]);
    const revoked = JSON.parse(await exec(["host", "revoke", "host_mac_studio", "--json"])) as {
      removed: boolean;
    };
    assert.equal(revoked.removed, true);

    // 5. kipivo mcp add/list/test/remove
    await exec([
      "mcp",
      "add",
      "--name",
      "docs-mcp",
      "--transport",
      "http",
      "--endpoint",
      "http://127.0.0.1:9999/mcp",
      "--json",
    ]);
    const mcpList = (await exec(["mcp", "list", "--json"]))
      .split("\n")
      .filter((line) => line.trim().length > 0)
      .map((line) => JSON.parse(line) as { name: string });
    assert.equal(mcpList.length, 1);
    assert.equal(mcpList[0]?.name, "docs-mcp");
    const mcpTest = JSON.parse(
      await exec(["mcp", "test", "docs-mcp", "--json"], {
        authHooks: {
          async fetchImpl() {
            return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { tools: [] } }), {
              status: 200,
            });
          },
        },
      }),
    ) as { ok: boolean };
    assert.equal(mcpTest.ok, true);
    const mcpRem = JSON.parse(await exec(["mcp", "remove", "docs-mcp", "--json"])) as {
      removed: boolean;
    };
    assert.equal(mcpRem.removed, true);
    const logoutJson = JSON.parse(
      await exec(["auth", "logout", "--json"], {
        authHooks: {
          async fetchImpl() {
            return new Response(JSON.stringify({ ok: true }), { status: 200 });
          },
        },
      }),
    ) as { ok: boolean; cleared: boolean };
    assert.equal(logoutJson.cleared, true);

    await assert.rejects(exec(["secrets", "list"]), /auth login/);
    await assert.rejects(exec(["mcp", "list"]), /auth login/);
    await exec(["doctor", "--json"]);
  } finally {
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test("login binds all local commands to the exact authenticated user id", async (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "kipivo-account-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  let userId = "abc",
    email = "same@example.org";
  const command = async (...args: string[]) => {
    let out = "";
    await runCli([...args, "--state-dir", base, "--json"], {
      stdout: (line) => {
        out += line;
      },
      stderr: () => {},
      authHooks: {
        openBrowser(url) {
          const link = new URL(url);
          const cb = new URL(link.searchParams.get("redirect_uri")!);
          cb.searchParams.set("code", "fixture");
          cb.searchParams.set("state", link.searchParams.get("state")!);
          void fetch(cb);
        },
        async fetchImpl() {
          return Response.json({
            user: { id: userId, email },
            accessToken: crypto.randomUUID(),
            expiresAt: new Date(Date.now() + 3600000).toISOString(),
          });
        },
      },
    });
    return JSON.parse(out);
  };
  const login = () => command("auth", "login");
  const keys = async () => (await command("secrets", "list")).keys;
  const set = (key: string) => command("secrets", "set", "--key", key, "--value", "test");
  fs.writeFileSync(path.join(base, "secrets.vault.json"), JSON.stringify({ legacy: "unclaimed" }));
  const first = await login();
  assert.equal(
    first.authFilePath,
    path.join(
      base,
      "users",
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
      "auth.json",
    ),
  );
  assert.deepEqual(await keys(), []);
  await set("first");
  userId = "../abc";
  const second = await login();
  assert.equal(path.dirname(path.dirname(second.authFilePath)), path.join(base, "users"));
  assert.notEqual(first.authFilePath, second.authFilePath);
  assert.equal(fs.existsSync(first.authFilePath), false);
  assert.deepEqual(await keys(), []);
  await set("second");
  userId = "abc";
  email = "changed@example.org";
  await login();
  assert.deepEqual(await keys(), ["first"]);
  assert.equal(fs.existsSync(second.authFilePath), false);
  const auth = JSON.parse(fs.readFileSync(first.authFilePath, "utf8"));
  fs.writeFileSync(
    first.authFilePath,
    JSON.stringify({ ...auth, user: { ...auth.user, id: "other" } }),
  );
  await assert.rejects(keys(), /auth login/);
  fs.writeFileSync(path.join(base, "active-user.json"), JSON.stringify("../abc"));
  await assert.rejects(keys(), /auth login/);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(base, "secrets.vault.json"), "utf8")), {
    legacy: "unclaimed",
  });
});

test("desktop sidecar accepts only the selected, unexpired native session", (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "kipivo-native-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const dir = userStateDir(base, "desktop");
  fs.mkdirSync(dir, { recursive: true });
  const session = (userId: string, expiresAtMs: number) =>
    fs.writeFileSync(
      path.join(dir, "desktop-session.json"),
      JSON.stringify({ session: JSON.stringify({ userId, expiresAtMs }) }),
    );
  assert.equal(validDesktopProfile(dir), false);
  session("desktop", Date.now() + 60000);
  assert.equal(validDesktopProfile(dir), true);
  session("desktop", Date.now());
  assert.equal(validDesktopProfile(dir), false);
  session("other", Date.now() + 60000);
  assert.equal(validDesktopProfile(dir), false);
  if (process.platform !== "win32") {
    const other = userStateDir(base, "other");
    fs.symlinkSync(dir, other);
    assert.throws(() => userStateDir(base, "other"), /Invalid account path/);
    assert.equal(validDesktopProfile(other), false);
  }
});

test("run rejects unknown subcommands before creating a task", async () => {
  const { handleWorkspaceOpsCommand } = await import("./commands/workspace-ops.js");
  const sent: string[] = [];
  const ctx = {
    client: {
      commands: {
        execute: async ({ body }: { body: { type: string } }) => {
          sent.push(body.type);
          return { ok: true, data: { taskId: "tsk_test" } };
        },
      },
    },
    print: () => {},
  } as unknown as Parameters<typeof handleWorkspaceOpsCommand>[2];
  const flags = ["--workspace", "ws_test", "--project", "proj_test", "--prompt", "fixture"];
  await assert.rejects(handleWorkspaceOpsCommand("run", ["strat", ...flags], ctx), /Unknown run/);
  await assert.rejects(
    handleWorkspaceOpsCommand("run", ["--json", "strat", ...flags], ctx),
    /Unknown run/,
  );
  await assert.rejects(
    handleWorkspaceOpsCommand("run", [...flags, "--worktre-only"], ctx),
    /Unknown run/,
  );
  await assert.rejects(
    handleWorkspaceOpsCommand("run", [...flags, "--model", "--json"], ctx),
    /Missing value/,
  );
  assert.deepEqual(sent, []);
  await handleWorkspaceOpsCommand("run", [...flags, "--json", "--worktree-only"], ctx);
  assert.deepEqual(sent, ["task.create", "run.start"]);
});
