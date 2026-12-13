import { readBotResponse } from "../shared/http-response.js";
import { BotMcpToolSchema, type BotMcpServer } from "@kipivo/protocol/domain";
import { redactSecrets } from "@kipivo/core";
import { z } from "zod";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import {
  McpToolBridge,
  type HashPort,
  type McpInvocationDecision,
  type McpServerDescriptor,
  type McpToolDescriptor,
  type PolicyEngine,
} from "@kipivo/core";

export interface McpRuntimeServerConfig extends McpServerDescriptor {
  args?: string[];
  headers?: Record<string, string>;
}

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: number | string;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

export interface McpCallOutcome {
  ok: boolean;
  decision: McpInvocationDecision;
  result?: unknown;
  error?: string;
}

class StdioMcpConnection {
  readonly #child: ChildProcessWithoutNullStreams;
  readonly #pending = new Map<
    number,
    { resolve: (res: JsonRpcResponse) => void; reject: (err: Error) => void }
  >();
  #buffer = "";
  #nextId = 1;
  #closed = false;

  constructor(command: string, args: string[] = []) {
    this.#child = spawn(command, args, { stdio: ["pipe", "pipe", "pipe"] });
    this.#child.stdout.setEncoding("utf8");
    this.#child.stdout.on("data", (chunk: string) => {
      this.#buffer += chunk;
      let nl = this.#buffer.indexOf("\n");
      while (nl !== -1) {
        const line = this.#buffer.slice(0, nl).trim();
        this.#buffer = this.#buffer.slice(nl + 1);
        if (line.length > 0) {
          try {
            const parsed = JSON.parse(line) as JsonRpcResponse;
            const id = typeof parsed.id === "number" ? parsed.id : Number(parsed.id);
            const waiter = this.#pending.get(id);
            if (waiter) {
              this.#pending.delete(id);
              waiter.resolve(parsed);
            }
          } catch {
            // Ignore non-JSON stdout noise
          }
        }
        nl = this.#buffer.indexOf("\n");
      }
    });
    this.#child.on("exit", () => {
      this.#closed = true;
      for (const [, waiter] of this.#pending) {
        waiter.reject(new Error("MCP stdio process exited"));
      }
      this.#pending.clear();
    });
  }

  async request(
    method: string,
    params: Record<string, unknown>,
    timeoutMs = 10_000,
  ): Promise<unknown> {
    if (this.#closed) {
      throw new Error("MCP stdio connection is closed");
    }
    const id = this.#nextId++;
    const payload = JSON.stringify({ jsonrpc: "2.0", id, method, params });

    return await new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new Error(`MCP stdio request "${method}" timed out`));
      }, timeoutMs);

      this.#pending.set(id, {
        resolve(res) {
          clearTimeout(timer);
          if (res.error) {
            reject(new Error(`MCP JSON-RPC error ${res.error.code}: ${res.error.message}`));
          } else {
            resolve(res.result);
          }
        },
        reject(err) {
          clearTimeout(timer);
          reject(err);
        },
      });

      this.#child.stdin.write(`${payload}\n`);
    });
  }

  stop(): void {
    if (!this.#closed) {
      this.#closed = true;
      this.#child.kill("SIGTERM");
    }
  }
}

/**
 * Real JSON-RPC 2.0 MCP Client Runtime supporting HTTP/SSE and isolated stdio servers.
 * Auto-discovers tools into Core's `McpToolBridge` and enforces PolicyEngine + Approval(digest)
 * on every `callTool` invocation.
 */
export class McpClientRuntime {
  readonly bridge = new McpToolBridge();
  readonly #configs = new Map<string, McpRuntimeServerConfig>();
  readonly #stdioConns = new Map<string, StdioMcpConnection>();
  readonly #fetchImpl: typeof fetch;
  #nextHttpId = 1;

  async discoverManaged(serverId: string, endpoint: string): Promise<BotMcpServer["tools"]> {
    const config: McpRuntimeServerConfig = {
      serverId,
      endpoint,
      transport: "http_sse",
      readOnlyByDefault: false,
      headers: {},
    };
    this.registerServer(config);
    const init = await this.#rpc(serverId, "initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "kipivo", version: "1" },
    });
    const { protocolVersion } = z
      .object({ protocolVersion: z.enum(["2025-03-26", "2025-06-18", "2025-11-25"]) })
      .parse(init);
    config.headers!["MCP-Protocol-Version"] = protocolVersion;
    await this.#rpc(serverId, "notifications/initialized", {});
    const { tools } = z
      .object({
        tools: z
          .array(
            z.object({
              name: z.string(),
              description: z.string().optional(),
              inputSchema: z.record(z.string(), z.unknown()),
              annotations: z.object({ readOnlyHint: z.boolean().optional() }).optional(),
            }),
          )
          .max(64),
        nextCursor: z.never().optional(),
      })
      .parse(await this.#rpc(serverId, "tools/list", {}));
    if (new Set(tools.map((t) => t.name)).size !== tools.length)
      throw new Error("MCP_DUPLICATE_TOOL");
    return tools
      .map((t) => {
        const tool = BotMcpToolSchema.parse({
          name: t.name,
          description: redactSecrets(t.description ?? "").slice(0, 400),
          inputSchema: redactSecrets(JSON.stringify(t.inputSchema)),
          readOnly: t.annotations?.readOnlyHint === true,
        });
        this.bridge.registerTool({
          serverId,
          toolName: tool.name,
          description: tool.description,
          readOnly: tool.readOnly,
        });
        return tool;
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  constructor(options: { fetchImpl?: typeof fetch } = {}) {
    this.#fetchImpl = options.fetchImpl ?? globalThis.fetch;
  }

  registerServer(config: McpRuntimeServerConfig): void {
    this.#configs.set(config.serverId, config);
    this.bridge.registerServer({
      serverId: config.serverId,
      transport: config.transport,
      endpoint: config.endpoint,
      ...(config.readOnlyByDefault !== undefined
        ? { readOnlyByDefault: config.readOnlyByDefault }
        : {}),
    });
  }

  removeServer(serverId: string): boolean {
    const conn = this.#stdioConns.get(serverId);
    if (conn) {
      conn.stop();
      this.#stdioConns.delete(serverId);
    }
    return this.#configs.delete(serverId);
  }

  listServers(): McpRuntimeServerConfig[] {
    return [...this.#configs.values()];
  }

  listTools(): McpToolDescriptor[] {
    return this.bridge.listTools().filter((t) => this.#configs.has(t.serverId));
  }

  async discoverTools(serverId: string): Promise<McpToolDescriptor[]> {
    const raw = (await this.#rpc(serverId, "tools/list", {})) as {
      tools?: Array<{ name: string; description?: string; readOnly?: boolean }>;
    };
    const discovered: McpToolDescriptor[] = [];
    for (const item of raw?.tools ?? []) {
      if (!item?.name) continue;
      const descriptor: McpToolDescriptor = {
        serverId,
        toolName: item.name,
        description: item.description ?? `MCP tool ${item.name}`,
        ...(item.readOnly !== undefined ? { readOnly: item.readOnly } : {}),
      };
      this.bridge.registerTool(descriptor);
      discovered.push(descriptor);
    }
    return discovered;
  }

  async callTool(input: {
    policy: PolicyEngine;
    hash: HashPort;
    runId: string;
    serverId: string;
    toolName: string;
    arguments: Record<string, unknown>;
    targetPath?: string;
    approvedDigest?: string;
  }): Promise<McpCallOutcome> {
    const decision = this.bridge.evaluateInvocation({
      policy: input.policy,
      hash: input.hash,
      runId: input.runId,
      serverId: input.serverId,
      toolName: input.toolName,
      arguments: input.arguments,
      ...(input.targetPath ? { targetPath: input.targetPath } : {}),
    });

    if (decision.policy.effect === "deny") {
      return {
        ok: false,
        decision,
        error: `Policy denied MCP tool ${input.serverId}:${input.toolName}: ${decision.policy.reason}`,
      };
    }

    if (decision.policy.effect === "require_approval" && input.approvedDigest !== decision.digest) {
      return {
        ok: false,
        decision,
        error: `Approval required for MCP tool ${input.serverId}:${input.toolName} (digest=${decision.digest})`,
      };
    }

    const result = await this.#rpc(input.serverId, "tools/call", {
      name: input.toolName,
      arguments: input.arguments,
    });
    return { ok: true, decision, result };
  }

  async #rpc(serverId: string, method: string, params: Record<string, unknown>): Promise<unknown> {
    const config = this.#configs.get(serverId);
    if (!config) {
      throw new Error(`Unknown MCP server: ${serverId}`);
    }

    if (config.transport === "http_sse") {
      const id = this.#nextHttpId++;
      const notification = method.startsWith("notifications/");
      const res = await this.#fetchImpl(config.endpoint, {
        redirect: "error",
        credentials: "omit",
        signal: AbortSignal.timeout(12_000),
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          ...config.headers,
        },
        body: JSON.stringify({ jsonrpc: "2.0", ...(notification ? {} : { id }), method, params }),
      });
      if (!res.ok) {
        void res.body?.cancel().catch(() => {});
        throw new Error(`MCP HTTP server "${serverId}" returned HTTP ${res.status}`);
      }
      if (notification) {
        void res.body?.cancel().catch(() => {});
        return;
      }
      if (method === "initialize" && config.headers) {
        const session = res.headers.get("Mcp-Session-Id");
        if (session) {
          if (!/^[!-~]{1,256}$/.test(session)) throw new Error("MCP_SESSION");
          config.headers["Mcp-Session-Id"] = session;
        }
      }
      const contentType = res.headers.get("content-type") ?? "";
      const rpcRes: JsonRpcResponse = contentType.includes("text/event-stream")
        ? await readMcpEvent(res, id)
        : JSON.parse(await readBotResponse(res, 512 * 1024));
      if (rpcRes.jsonrpc !== "2.0" || rpcRes.id !== id) throw new Error("MCP_BAD_RESPONSE");
      if (rpcRes.error) {
        throw new Error(`MCP JSON-RPC error ${rpcRes.error.code}: ${rpcRes.error.message}`);
      }
      return rpcRes.result;
    }

    let conn = this.#stdioConns.get(serverId);
    if (!conn) {
      conn = new StdioMcpConnection(config.endpoint, config.args ?? []);
      this.#stdioConns.set(serverId, conn);
    }
    return await conn.request(method, params);
  }

  stop(): void {
    for (const [, conn] of this.#stdioConns) {
      conn.stop();
    }
    this.#stdioConns.clear();
  }
}

// A stream can contain progress notifications or remain open after our response.
async function readMcpEvent(res: Response, id: number): Promise<JsonRpcResponse> {
  const reader = res.body?.getReader();
  if (!reader) throw new Error("MCP_EMPTY_EVENT");
  let buffer = "",
    size = 0;
  const decoder = new TextDecoder();
  try {
    for (;;) {
      const { value, done } = await reader.read();
      size += value?.length ?? 0;
      if (size > 512 * 1024) throw new Error("MCP_EVENT_TOO_LARGE");
      buffer += decoder.decode(value, { stream: !done });
      const messages = buffer.split(/\r?\n\r?\n/);
      buffer = done ? "" : messages.pop()!;
      for (const event of messages) {
        const text = event
          .split(/\r?\n/)
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).trim())
          .join("\n");
        if (!text) continue;
        const payload = JSON.parse(text);
        if (payload.id === id) return payload;
      }
      if (done) throw new Error("MCP_NO_RESPONSE");
    }
  } finally {
    void reader.cancel().catch(() => {});
  }
}
