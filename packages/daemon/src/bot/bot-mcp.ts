import { createHash, randomInt, randomUUID } from "node:crypto";
import { coreContract } from "@kipivo/contract/core";
import { computeApprovalDigest, McpToolBridge, PolicyEngine, redactSecrets } from "@kipivo/core";
import {
  botMcpEligible,
  BotMcpEndpointSchema,
  BotMcpServerSchema,
  type BotMcpCall,
  type BotMcpInvocation,
  type BotMcpScope,
  type BotMcpTarget,
} from "@kipivo/protocol/domain";
import type { BotStorageSlice } from "@kipivo/storage";
import { implement, ORPCError } from "@orpc/server";
import { z } from "zod";
import { McpClientRuntime } from "../adapters/mcp-client.js";

import { BotPi } from "./bot-pi.js";
type Options = {
  stateDir?: string;
  storage: Pick<BotStorageSlice, "botMcp" | "bots" | "runInTransaction">;
  active: (now: number) => boolean;
  nowMs: () => number;
  fetchImpl?: typeof fetch;
};
type Decision = BotMcpScope & Pick<BotMcpCall, "digest" | "id">;
const hash = { sha256Hex: (value: string) => createHash("sha256").update(value).digest("hex") };
const policy = new PolicyEngine();
const command =
  /^(?:shell|bash|exec(?:ute)?|cmd|command|terminal|eval|script|powershell|spawn|process|run)(?:_|-|$)/i;
function check(ok: unknown): asserts ok {
  if (!ok) throw new ORPCError("PRECONDITION_FAILED");
}
const scalar = z.union([z.string(), z.number(), z.boolean(), z.null()]);
function parseArgs(raw: string) {
  try {
    // This surface supports simple parameters. Opaque nested payloads could hide
    // path, credential or command arguments from review.
    const args = z.record(z.string().regex(/^[a-zA-Z][\w-]{0,63}$/), scalar).parse(JSON.parse(raw));
    check(redactSecrets(JSON.stringify(args)) === JSON.stringify(args));
    return args;
  } catch {
    throw new ORPCError("BAD_REQUEST");
  }
}
export class BotMcpService {
  readonly pi: BotPi;
  private store;
  private closed = false;
  constructor(private readonly opts: Options) {
    this.store = opts.storage.botMcp;
    this.store.recover();
    this.pi = new BotPi(this.store, this, {
      stateDir: opts.stateDir ?? ":memory:",
      now: opts.nowMs,
    });
  }
  close() {
    this.closed = true;
    this.pi.close();
  }
  private session(scope: BotMcpScope) {
    const now = this.opts.nowMs();
    if (this.closed || !this.opts.active(now)) throw new ORPCError("UNAUTHORIZED");
    const bot = this.opts.storage.bots.get(scope.workspaceId, scope.botId);
    if (!bot || bot.disabled) throw new ORPCError("NOT_FOUND");
    this.store.expire(new Date(now).toISOString());
    return now;
  }
  private current(target: BotMcpTarget) {
    this.session(target);
    const server = this.store.get(target);
    if ((server?.version ?? 0) !== target.version) throw new ORPCError("CONFLICT");
    return server;
  }
  list(scope: BotMcpScope) {
    this.session(scope);
    return this.store.list(scope);
  }
  history(scope: BotMcpScope & { before?: string }) {
    this.session(scope);
    return this.store.history(scope, scope.before);
  }
  async probe(scope: BotMcpScope, id: string) {
    const server = this.list(scope).find((s) => s.serverId === id);
    check(server);
    const client = new McpClientRuntime(this.opts);
    try {
      const tools = await client.discoverManaged(id, server.endpoint);
      check(JSON.stringify(tools) === JSON.stringify(server.tools));
      return server.allowed;
    } finally {
      client.stop();
    }
  }
  async install(input: BotMcpTarget & { endpoint: string; confirm: true }) {
    this.current(input);
    check(input.confirm === true && BotMcpEndpointSchema.safeParse(input.endpoint).success);
    const client = new McpClientRuntime(this.opts);
    try {
      const tools = await client.discoverManaged(input.serverId, input.endpoint);
      return this.opts.storage.runInTransaction(() => {
        this.current(input);
        // A fresh installation, including refresh, revokes every tool and pending approval.
        const server = BotMcpServerSchema.parse({
          ...input,
          version: randomInt(1, 2 ** 47),
          tools,
          allowed: [],
        });
        this.store.replace(input, server);
        return server;
      });
    } catch (e) {
      if (e instanceof ORPCError) throw e;
      throw new ORPCError("PRECONDITION_FAILED");
    } finally {
      client.stop();
    }
  }
  permissions(input: BotMcpTarget & { allowed: string[]; confirm: true }) {
    return this.opts.storage.runInTransaction(() => {
      const current = this.current(input);
      check(current && input.confirm === true);
      check(
        input.allowed.every((name) =>
          current.tools.some((t) => t.name === name && botMcpEligible(t)),
        ),
      );
      const server = {
        ...current,
        allowed: [...new Set(input.allowed)],
        version: current.version + 1,
      };
      this.store.replace(input, server);
      return server;
    });
  }
  remove(input: BotMcpTarget & { confirm: true }) {
    return this.opts.storage.runInTransaction(() => {
      check(this.current(input) && input.confirm === true);
      this.store.replace(input);
      return true as const;
    });
  }
  private assess(input: BotMcpInvocation, id: string, expiresAt: string) {
    const server = this.current(input);
    check(server && BotMcpEndpointSchema.safeParse(server.endpoint).success);
    const descriptor = server.tools.find((t) => t.name === input.tool);
    check(descriptor);
    const args = parseArgs(input.args);
    const bridge = new McpToolBridge();
    bridge.registerServer({
      serverId: server.serverId,
      endpoint: server.endpoint,
      transport: "http_sse",
      readOnlyByDefault: false,
    });
    bridge.registerTool({
      serverId: server.serverId,
      toolName: input.tool,
      description: descriptor.description,
      readOnly: descriptor.readOnly,
    });
    let blocked = !server.allowed.includes(input.tool) || !botMcpEligible(descriptor);
    let targetPath: string | undefined;
    for (const [key, value] of Object.entries(args)) {
      if (
        command.test(key) ||
        /password|token|secret|api_?key|authoriz|credential|argv|^args$/i.test(key)
      )
        blocked = true;
      if (typeof value !== "string") continue;
      if (/(?:^|[\\/])\.\.(?:[\\/]|$)|^(?:~|[\\/]|[a-z]+:)|\p{Cc}/iu.test(value)) blocked = true;
      if (/path|file|dir|root|target/i.test(key)) {
        if (targetPath !== undefined) blocked = true;
        targetPath = value;
      }
    }
    const invocation = {
      policy,
      hash,
      runId: id,
      serverId: server.serverId,
      toolName: input.tool,
      arguments: args,
      ...(targetPath ? { targetPath } : {}),
    };
    const decision = bridge.evaluateInvocation(invocation);
    const digest = computeApprovalDigest(hash, decision.actionKind, {
      id,
      expiresAt,
      workspaceId: server.workspaceId,
      botId: server.botId,
      version: server.version,
      endpoint: server.endpoint,
      tool: descriptor,
      request: decision.digest,
    });
    return {
      decision,
      digest,
      invocation,
      server,
      blocked: blocked || decision.policy.effect === "deny",
    };
  }
  preview(input: BotMcpInvocation) {
    const now = this.session(input);
    const expiresAt = new Date(now + 120_000).toISOString();
    const id = randomUUID();
    const { decision, server, digest, blocked } = this.assess(input, id, expiresAt);
    const { workspaceId, botId, serverId, version, endpoint } = server;
    const call: BotMcpCall = {
      workspaceId,
      botId,
      serverId,
      version,
      endpoint,
      id,
      digest,
      tool: input.tool,
      createdAt: new Date(now).toISOString(),
      expiresAt,
      status: blocked ? "denied" : "pending",
      tier: decision.policy.effect === "require_approval" ? decision.policy.tier : "L2",
    };
    this.store.insert(call);
    return call;
  }
  private pending(input: Decision) {
    this.session(input);
    const call = this.store.call(input, input.id);
    check(call && call.status === "pending" && call.digest === input.digest);
    return call;
  }
  cancel(input: Decision) {
    return this.store.transition(this.pending(input), "cancelled");
  }
  async invoke(
    input: BotMcpInvocation & Decision & { confirm: true },
    signal?: AbortSignal,
    expiresAt?: string,
  ) {
    check(input.confirm === true);
    const call = this.pending(input);
    const approved = this.assess(input, input.id, call.expiresAt);
    check(!approved.blocked && approved.digest === call.digest);
    const client = new McpClientRuntime(this.opts);
    let running: BotMcpCall | undefined;
    let status: BotMcpCall["status"] = "failed",
      output = "";
    try {
      // Re-discovery handles restarts and catalog drift. No arguments are sent before
      // the scoped, short-lived confirmation has been atomically consumed.
      const tools = await client.discoverManaged(call.serverId, call.endpoint);
      check(JSON.stringify(tools) === JSON.stringify(approved.server.tools));
      const { decision, invocation, digest, blocked } = this.assess(
        input,
        input.id,
        call.expiresAt,
      );
      check(!blocked && digest === call.digest);
      signal?.throwIfAborted();
      if (expiresAt) check(this.opts.nowMs() < Date.parse(expiresAt));
      running = this.store.transition(this.pending(input), "running");
      const response = await client.callTool({ ...invocation, approvedDigest: decision.digest });
      if (response.ok) {
        const result = z
          .object({ isError: z.boolean().optional(), content: z.array(z.unknown()) })
          .passthrough()
          .parse(response.result);
        status = result.isError ? "failed" : "succeeded";
        output = redactSecrets(JSON.stringify(result)).slice(0, 8192);
      }
    } catch {
      // A transport error after submission is ambiguous and must not be retried.
      if (this.closed) throw new ORPCError("UNAUTHORIZED");
      if (!running) {
        const current = this.store.call(input, input.id);
        if (current?.status === "pending") this.store.transition(current, "failed");
        throw new ORPCError("PRECONDITION_FAILED");
      }
      status = "uncertain";
    } finally {
      client.stop();
    }
    if (this.closed) throw new ORPCError("UNAUTHORIZED");
    const completed = this.store.transition(running, status);
    this.session(input);
    return { call: completed, output };
  }
}
export function createBotMcpRouter(service: BotMcpService) {
  const api = implement(coreContract.botMcp);
  return api.router({
    catalog: api.catalog.handler(({ input }) => service.pi.catalog(input)),
    configure: api.configure.handler(({ input }) => service.pi.configure(input)),
    probe: api.probe.handler(({ input }) => service.pi.probe(input)),
    activity: api.activity.handler(({ input }) => service.pi.activity(input)),
    decide: api.decide.handler(({ input }) => service.pi.decide(input)),
    list: api.list.handler(({ input }) => service.list(input)),
    install: api.install.handler(({ input }) => service.install(input)),
    permissions: api.permissions.handler(({ input }) => service.permissions(input)),
    remove: api.remove.handler(({ input }) => service.remove(input)),
    preview: api.preview.handler(({ input }) => service.preview(input)),
    invoke: api.invoke.handler(({ input }) => service.invoke(input)),
    cancel: api.cancel.handler(({ input }) => service.cancel(input)),
    history: api.history.handler(({ input }) => service.history(input)),
  });
}
