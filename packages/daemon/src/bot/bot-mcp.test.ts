import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SqliteStorage } from "@kipivo/storage";
import { BotMcpEndpointSchema, type BotMcpCall } from "@kipivo/protocol/domain";
import { BotMcpService } from "./bot-mcp.js";

const scope = { workspaceId: "workspace", botId: "bot" };
const setup = {
  ...scope,
  serverId: "docs",
  endpoint: "http://127.0.0.1:8099/mcp",
  version: 0,
  confirm: true,
} as const;
const request = (version: number) => ({
  ...scope,
  version,
  serverId: "docs",
  tool: "search",
  args: '{"query":"private-text"}',
});
const approval = ({ id, digest, version }: BotMcpCall) => ({
  ...request(version),
  id,
  digest,
  confirm: true as const,
});
function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "mcp-bot-"));
  const dbPath = join(dir, "core.db");
  let storage = new SqliteStorage({ dbPath });
  let now = Date.parse("2026-12-01T00:00:00Z");
  const createdAt = new Date(now).toISOString();
  storage.workspaces.insert({
    id: scope.workspaceId,
    name: "Workspace",
    version: 1,
    createdAt,
    updatedAt: createdAt,
  });
  storage.bots.insert({
    id: scope.botId,
    workspaceId: scope.workspaceId,
    name: "Bot",
    instructions: "",
    folders: [],
    avatar: "",
    environment: "local",
    modelProfile: "test",
    skills: [],
    memory: "",
    createdAt,
  });
  const methods: string[] = [];
  let online = true,
    changed = false,
    disconnected = false;
  function start() {
    return new BotMcpService({
      storage,
      active: () => online,
      nowMs: () => now,
      fetchImpl: async (url, options) => {
        assert.equal(url, setup.endpoint);
        assert.equal(options?.redirect, "error");
        const { id, method, params } = JSON.parse(String(options?.body));
        methods.push(method);
        const json = (result: unknown) => Response.json({ jsonrpc: "2.0", id, result });
        if (method === "initialize")
          return Response.json(
            { jsonrpc: "2.0", id, result: { protocolVersion: "2025-06-18" } },
            { headers: { "Mcp-Session-Id": "session" } },
          );
        assert.equal(new Headers(options?.headers).get("Mcp-Session-Id"), "session");
        if (method === "notifications/initialized") {
          assert.equal(id, undefined);
          return new Response(null, { status: 202 });
        }
        if (method === "tools/list")
          return json({
            tools: [
              {
                name: "search",
                description: changed ? "Changed" : "Search",
                annotations: { readOnlyHint: true },
                inputSchema: { type: "object" },
              },
              { name: "delete", inputSchema: {} },
              { name: "shell_command", annotations: { readOnlyHint: true }, inputSchema: {} },
            ],
          });
        assert.equal(method, "tools/call");
        assert.equal(params.arguments.query, "private-text");
        if (disconnected) throw new Error("post-send disconnect");
        return json({
          content: [{ type: "text", text: "private-result Bearer 1234567890123456789" }],
        });
      },
    });
  }
  let api = start();
  t.after(() => {
    api.close();
    storage.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return {
    get api() {
      return api;
    },
    get store() {
      return storage.botMcp;
    },
    methods,
    async allow() {
      const { version } = await api.install(setup);
      return api.permissions({ ...setup, version, allowed: ["search"] }).version;
    },
    change() {
      changed = true;
    },
    disconnect() {
      disconnected = true;
    },
    logout() {
      online = false;
    },
    expire() {
      now += 120001;
    },
    restart() {
      api.close();
      storage.close();
      storage = new SqliteStorage({ dbPath });
      api = start();
    },
  };
}

test("managed MCP only accepts explicit local HTTP services and grants no tools by default", async (t) => {
  const f = fixture(t);
  for (const endpoint of [
    "node",
    "https://example.org/mcp",
    "http://127.0.0.1:80/mcp",
    "http://127.0.0.1:8080/mcp?token=t",
    "http://localhost:8888/mcp",
    "http://127.0.0.1:9000@evil.test/mcp",
  ]) {
    assert.equal(BotMcpEndpointSchema.safeParse(endpoint).success, false);
    await assert.rejects(f.api.install({ ...setup, endpoint }));
  }
  assert.equal(f.methods.length, 0);
  const server = await f.api.install(setup);
  assert.deepEqual(server.allowed, []);
  assert.equal(f.api.preview(request(server.version)).status, "denied");
  for (const tool of ["shell_command", "delete", "missing"])
    assert.throws(() => f.api.permissions({ ...setup, version: server.version, allowed: [tool] }));
  assert.throws(() => f.api.list({ ...scope, workspaceId: "other" }));
  await assert.rejects(f.api.install(setup));
  assert.equal(f.methods.includes("tools/call"), false);
});

test("scoped approvals verify PolicyEngine paths, digest, arguments, expiry and single-use before submitting", async (t) => {
  const f = fixture(t);
  const version = await f.allow();
  const args = request(version);
  assert.equal(f.api.preview({ ...args, args: '{"path":"x/../private"}' }).status, "denied");
  assert.equal(f.api.preview({ ...args, args: '{"path":"AGENTS.md"}' }).tier, "L3");
  assert.equal(f.api.preview({ ...args, args: '{"cmd":"anything"}' }).status, "denied");
  assert.throws(() => f.api.preview({ ...args, args: '{"nested":{"command":1}}' }));
  const preview = f.api.preview(args);
  const call = approval(preview);
  await assert.rejects(f.api.invoke({ ...call, args: "{}" }));
  await assert.rejects(f.api.invoke({ ...call, digest: "f".repeat(64) }));
  await assert.rejects(f.api.invoke({ ...call, workspaceId: "other" }));
  assert.equal(f.methods.includes("tools/call"), false);
  const both = await Promise.allSettled([f.api.invoke(call), f.api.invoke(call)]);
  const completed = both.find((result) => result.status === "fulfilled");
  assert.equal(completed?.value.call.status, "succeeded");
  assert.match(completed!.value.output, /\[REDACTED\]/);
  await assert.rejects(f.api.invoke(call));
  const cancelled = f.api.preview(args);
  f.api.cancel(cancelled);
  await assert.rejects(f.api.invoke(approval(cancelled)));
  const expired = f.api.preview(args);
  f.expire();
  await assert.rejects(f.api.invoke(approval(expired)));
  assert.equal(f.api.history(scope)[0]?.status, "expired");
  assert.doesNotMatch(JSON.stringify(f.api.history(scope)), /private-text|private-result|Bearer/);
  assert.equal(f.methods.filter((method) => method === "tools/call").length, 1);
});

test("server changes, revoked permissions, sign-out and failures never submit stale approvals", async (t) => {
  const f = fixture(t);
  const version = await f.allow();
  const first = approval(f.api.preview(request(version)));
  const configured = f.api.permissions({ ...setup, version, allowed: ["search"] });
  await assert.rejects(f.api.invoke(first));
  const changed = approval(f.api.preview(request(configured.version)));
  f.change();
  await assert.rejects(f.api.invoke(changed));
  const pending = approval(f.api.preview(request(configured.version)));
  f.api.remove({ ...setup, version: configured.version });
  await assert.rejects(f.api.invoke(pending));
  assert.deepEqual(f.api.list(scope), []);
  f.logout();
  await assert.rejects(f.api.install(setup));
  assert.equal(f.methods.includes("tools/call"), false);
});

test("restart retains configuration and audit, cancels pending and never replays interrupted requests", async (t) => {
  const f = fixture(t);
  const version = await f.allow();
  f.disconnect();
  const uncertain = await f.api.invoke(approval(f.api.preview(request(version))));
  assert.equal(uncertain.call.status, "uncertain");
  f.store.transition(f.api.preview(request(version)), "running");
  const pending = f.api.preview(request(version));
  f.restart();
  const [server] = f.api.list(scope);
  assert.deepEqual(server?.allowed, ["search"]);
  assert.deepEqual(
    f.api.history(scope).map((r) => r.status),
    ["cancelled", "uncertain", "uncertain"],
  );
  await assert.rejects(f.api.invoke(approval(pending)));
  const replacement = await f.api.install({ ...setup, version });
  assert.deepEqual(replacement.allowed, []);
  assert.equal(f.methods.filter((method) => method === "tools/call").length, 1);
});

test("Pi discovers only granted services, checks one-time approval and reuses managed MCP policy", async (t) => {
  const f = fixture(t);
  const { pi } = f.api;
  await f.allow();
  const item = pi.catalog(scope).find((s) => s.kind === "http")!;
  assert.deepEqual(pi.group(scope, "id").tools, []);
  pi.configure({
    ...scope,
    key: item.key,
    revision: item.revision,
    allowed: ["search"],
    skills: [],
    scheduled: false,
    confirm: true,
  });
  const group = pi.group(scope, "id");
  const stop = new AbortController();
  const call = {
    type: "toolCall",
    name: "call_tool",
    id: "test",
    arguments: { source: item.key, name: "search", kind: "tool", args: request(1).args },
  } as const;
  const result = group.execute(call, stop.signal);
  assert.equal(pi.activity(scope)[0]?.review, undefined);
  const pending = pi.activity({ ...scope, requestId: "id" })[0]!;
  assert.equal(pending.status, "pending");
  assert.equal(pending.review, request(1).args);
  const decision = { ...scope, id: pending.id, digest: pending.digest, approve: true };
  assert.throws(() => pi.decide({ ...decision, digest: "0".repeat(64) }));
  pi.decide(decision);
  assert.throws(() => pi.decide(decision));
  const outcome = await result;
  assert.match(outcome.text, /private-result/);
  assert.doesNotMatch(outcome.text, /123456789/);
  assert.equal(pi.activity(scope)[0]!.status, "succeeded");
  assert.ok(!JSON.stringify(pi.activity(scope)).includes("private-text"));
  const second = group.execute(call, stop.signal);
  pi.configure({
    ...scope,
    key: item.key,
    revision: item.revision,
    allowed: [],
    skills: [],
    scheduled: false,
    confirm: true,
  });
  assert.ok((await second).isError);
  assert.equal(pi.activity(scope)[0]!.status, "cancelled");
  assert.equal(f.methods.filter((m) => m === "tools/call").length, 1);
});
test("Web access rejects private destinations and schedules cannot send unrelated data", async (t) => {
  const f = fixture(t);
  const { pi } = f.api;
  const web = pi.catalog(scope)[0]!;
  const grant = {
    ...scope,
    key: web.key,
    revision: web.revision,
    allowed: ["web_search", "fetch_content"],
    skills: [] as string[],
    scheduled: false,
    confirm: true,
  } as const;
  pi.configure({ ...grant, allowed: [...grant.allowed] });
  assert.equal(pi.group(scope, "id", "a").tools.length, 0);
  const group = pi.group(scope, "id");
  const stop = new AbortController();
  for (const url of [
    "file:///a",
    "https://localhost",
    "https://127.0.0.1/",
    "https://[::1]/",
    "https://a:b@example.com",
    "https://example.org/?token=secret",
  ]) {
    assert.ok(
      (
        await group.execute(
          { type: "toolCall", id: "id", name: "fetch_content", arguments: { url } },
          stop.signal,
        )
      ).isError,
    );
  }
  const pending = group.execute(
    { type: "toolCall", id: "id", name: "web_search", arguments: { query: "private-text" } },
    stop.signal,
  );
  stop.abort();
  assert.ok((await pending).isError);
  assert.equal(pi.activity(scope)[0]?.status, "cancelled");
  pi.configure({ ...grant, allowed: [...grant.allowed], scheduled: true });
  const scheduled = pi.group(scope, "id", "public docs");
  assert.deepEqual(
    scheduled.tools.map((t) => t.name),
    ["web_search"],
  );
  await assert.rejects(
    scheduled.execute(
      { type: "toolCall", id: "id", name: "web_search", arguments: { query: "private-text" } },
      new AbortController().signal,
    ),
  );
});
