import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { PolicyEngine } from "../policy/index.js";
import { BudgetGuard, McpToolBridge } from "./index.js";

const hashPort = {
  sha256Hex: (input: string) => createHash("sha256").update(input).digest("hex"),
};

test("BudgetGuard enforces token and USD cost limits deterministically", () => {
  const guard = new BudgetGuard({ maxTotalTokens: 1000, maxCostUsd: 0.05 });

  const s1 = guard.record({ inputTokens: 400, outputTokens: 200, costUsd: 0.015 });
  assert.equal(s1.exceeded, false);
  assert.equal(s1.totalTokens, 600);

  const s2 = guard.record({ inputTokens: 300, outputTokens: 250, costUsd: 0.02 });
  assert.equal(s2.exceeded, true);
  assert.match(s2.reason ?? "", /Total tokens 1150 exceeded limit 1000/);

  const costGuard = new BudgetGuard({ maxCostUsd: 0.02 });
  const c1 = costGuard.record({ inputTokens: 10, outputTokens: 10, costUsd: 0.025 });
  assert.equal(c1.exceeded, true);
  assert.match(c1.reason ?? "", /Cost \$0\.0250 exceeded limit \$0\.0200/);
});

test("McpToolBridge enforces PolicyEngine and deterministic Approval(digest) for HTTP/SSE and Runner-stdio MCP tools", () => {
  const policy = new PolicyEngine();
  const bridge = new McpToolBridge();

  bridge.registerServer({
    serverId: "github",
    transport: "http_sse",
    endpoint: "https://mcp.github.example/sse",
    readOnlyByDefault: false,
  });
  bridge.registerServer({
    serverId: "docs",
    transport: "runner_stdio",
    endpoint: "npx @kipivo/mcp-docs",
    readOnlyByDefault: true,
  });

  bridge.registerTool({
    serverId: "github",
    toolName: "create_pr",
    description: "Create pull request",
    readOnly: false,
  });
  bridge.registerTool({
    serverId: "docs",
    toolName: "search",
    description: "Read-only doc search",
    readOnly: true,
  });

  // Mutating MCP tool ALWAYS requires approval with deterministic SHA-256 digest
  const prEval1 = bridge.evaluateInvocation({
    policy,
    hash: hashPort,
    runId: "run_1",
    serverId: "github",
    toolName: "create_pr",
    arguments: { title: "Ship GA", base: "main" },
  });
  const prEval2 = bridge.evaluateInvocation({
    policy,
    hash: hashPort,
    runId: "run_1",
    serverId: "github",
    toolName: "create_pr",
    arguments: { base: "main", title: "Ship GA" },
  });
  assert.equal(prEval1.policy.effect, "require_approval");
  assert.equal(prEval1.digest, prEval2.digest);

  // Read-only MCP tool is allowed when inside workspace, but denied on path traversal
  const docOk = bridge.evaluateInvocation({
    policy,
    hash: hashPort,
    runId: "run_1",
    serverId: "docs",
    toolName: "search",
    targetPath: "docs/adr/README.md",
    arguments: { q: "ADR-001" },
  });
  assert.equal(docOk.policy.effect, "allow");

  const docEscape = bridge.evaluateInvocation({
    policy,
    hash: hashPort,
    runId: "run_1",
    serverId: "docs",
    toolName: "search",
    targetPath: "../../etc/passwd",
    arguments: { q: "root" },
  });
  assert.equal(docEscape.policy.effect, "deny");
});
