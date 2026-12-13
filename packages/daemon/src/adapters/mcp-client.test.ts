import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { PolicyEngine, type HashPort } from "@kipivo/core";
import { McpClientRuntime } from "./mcp-client.js";

const hash: HashPort = {
  sha256Hex: (input) => createHash("sha256").update(input).digest("hex"),
};

test("McpClientRuntime discovers HTTP/SSE tools and enforces PolicyEngine + Approval(digest)", async () => {
  const runtime = new McpClientRuntime({
    async fetchImpl(_input, init) {
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        id: number;
        method: string;
        params?: { name?: string; arguments?: Record<string, unknown> };
      };
      if (body.method === "tools/list") {
        return new Response(
          `event: message\ndata: ${JSON.stringify({
            jsonrpc: "2.0",
            id: body.id,
            result: {
              tools: [
                { name: "read_doc", description: "Read docs", readOnly: true },
                { name: "deploy_prod", description: "Deploy to prod", readOnly: false },
              ],
            },
          })}\n\n`,
          { status: 200, headers: { "content-type": "text/event-stream" } },
        );
      }
      if (body.method === "tools/call") {
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: body.id,
            result: { invoked: body.params?.name, args: body.params?.arguments },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("{}", { status: 404 });
    },
  });

  runtime.registerServer({
    serverId: "docs",
    transport: "http_sse",
    endpoint: "http://mcp.local/sse",
    readOnlyByDefault: true,
  });

  const tools = await runtime.discoverTools("docs");
  assert.equal(tools.length, 2);

  const policy = new PolicyEngine();

  // Read-only tool allowed without approval
  const readRes = await runtime.callTool({
    policy,
    hash,
    runId: "run_mcp_1",
    serverId: "docs",
    toolName: "read_doc",
    arguments: { slug: "arch" },
  });
  assert.equal(readRes.ok, true);
  assert.deepEqual(readRes.result, { invoked: "read_doc", args: { slug: "arch" } });

  // Mutating tool requires explicit digest approval first
  const blocked = await runtime.callTool({
    policy,
    hash,
    runId: "run_mcp_1",
    serverId: "docs",
    toolName: "deploy_prod",
    arguments: { env: "prod" },
  });
  assert.equal(blocked.ok, false);
  assert.match(blocked.error ?? "", /Approval required/);

  // Passing matching Approval(digest) permits execution
  const approved = await runtime.callTool({
    policy,
    hash,
    runId: "run_mcp_1",
    serverId: "docs",
    toolName: "deploy_prod",
    arguments: { env: "prod" },
    approvedDigest: blocked.decision.digest,
  });
  assert.equal(approved.ok, true);
  assert.deepEqual(approved.result, { invoked: "deploy_prod", args: { env: "prod" } });

  runtime.stop();
});

test("McpClientRuntime communicates with a real stdio JSON-RPC 2.0 child MCP server", async () => {
  const script = `
    const readline = require("node:readline");
    const rl = readline.createInterface({ input: process.stdin });
    rl.on("line", (line) => {
      if (!line.trim()) return;
      const msg = JSON.parse(line);
      if (msg.method === "tools/list") {
        process.stdout.write(JSON.stringify({
          jsonrpc: "2.0",
          id: msg.id,
          result: { tools: [{ name: "echo_ping", description: "Ping stdio", readOnly: true }] }
        }) + "\\n");
      } else if (msg.method === "tools/call") {
        process.stdout.write(JSON.stringify({
          jsonrpc: "2.0",
          id: msg.id,
          result: { pong: msg.params.arguments.text }
        }) + "\\n");
      }
    });
  `;

  const runtime = new McpClientRuntime();
  try {
    runtime.registerServer({
      serverId: "local_stdio",
      transport: "runner_stdio",
      endpoint: process.execPath,
      args: ["-e", script],
      readOnlyByDefault: true,
    });

    const tools = await runtime.discoverTools("local_stdio");
    assert.equal(tools.length, 1);
    assert.equal(tools[0]?.toolName, "echo_ping");

    const policy = new PolicyEngine();
    const res = await runtime.callTool({
      policy,
      hash,
      runId: "run_stdio_1",
      serverId: "local_stdio",
      toolName: "echo_ping",
      arguments: { text: "hello-stdio-mcp" },
    });
    assert.equal(res.ok, true);
    assert.deepEqual(res.result, { pong: "hello-stdio-mcp" });
  } finally {
    runtime.stop();
  }
});
