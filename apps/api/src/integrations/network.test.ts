import { expect, test } from "bun:test";
import { discoverTools, withMcp } from "./mcp";
import { integrationFetch, integrationUrl, resolveIntegrationHost } from "./network";

test("rejects private and mixed DNS replies before making an MCP request", async () => {
  for (const host of [
    "127.0.0.1",
    "10.0.0.1",
    "169.254.169.254",
    "100.64.0.1",
    "[::1]",
    "[::ffff:192.168.0.1]",
    "[::192.168.0.1]",
    "[fd00::1]",
  ]) {
    await expect(resolveIntegrationHost(host)).rejects.toThrow();
  }
  await expect(
    resolveIntegrationHost("fixture.example", false, async () => [
      { address: "93.184.215.14" },
      { address: "192.168.0.1" },
    ]),
  ).rejects.toThrow();
  await expect(
    resolveIntegrationHost("fixture.example", false, async () => [{ address: "93.184.215.14" }]),
  ).resolves.toBe("93.184.215.14");
  expect(() => integrationUrl("https://user:secret@fixture.example/")).toThrow();
  expect(() => integrationUrl("http://fixture.example/")).toThrow();
});

test("discovers and calls tools against a bounded mock MCP endpoint without following redirects", async () => {
  const invocations: Record<string, unknown>[] = [];
  const requests: { path: string; auth: string | null; host: string | null }[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request): Promise<Response> {
      const path = new URL(request.url).pathname;
      requests.push({
        path,
        auth: request.headers.get("authorization"),
        host: request.headers.get("host"),
      });
      if (path === "/redirect") return Response.redirect(new URL("/private", request.url));
      if (request.method !== "POST") return new Response(null, { status: 405 });
      const message = await request.json();
      if (!message.id && message.id !== 0) return new Response(null, { status: 202 });
      let result: unknown;
      if (message.method === "initialize")
        result = {
          protocolVersion: message.params.protocolVersion,
          capabilities: { tools: {} },
          serverInfo: { name: "mock", version: "1" },
        };
      if (message.method === "tools/list")
        result = {
          tools: [{ name: "status", description: "Status", inputSchema: { type: "object" } }],
        };
      if (message.method === "tools/call") {
        invocations.push(message.params);
        result = { content: [{ type: "text", text: "fixture output" }] };
      }
      return Response.json({ jsonrpc: "2.0", id: message.id, result });
    },
  });
  try {
    const remote = {
      endpointUrl: new URL("/mcp", server.url).href,
      transport: "streamable_http" as const,
      headers: { authorization: "Bearer fixture" },
    };
    expect(await discoverTools(remote, { allowLoopback: true })).toEqual([
      { name: "status", description: "Status" },
    ]);
    expect(
      await withMcp(
        remote,
        (client, signal) =>
          client.callTool({ name: "status", arguments: {} }, undefined, { signal }),
        { allowLoopback: true },
      ),
    ).toEqual({ content: [{ type: "text", text: "fixture output" }] });
    expect(invocations).toEqual([{ name: "status", arguments: {} }]);
    expect(
      requests.every(
        (request) => request.auth === "Bearer fixture" && request.host === new URL(server.url).host,
      ),
    ).toBe(true);
    const fetch = integrationFetch(server.url, AbortSignal.timeout(1_000), true);
    await expect(fetch(new URL("/redirect", server.url))).rejects.toThrow();
    await expect(fetch("http://different.example/")).rejects.toThrow();
    expect(requests.some((request) => request.path === "/private")).toBe(false);
  } finally {
    await server.stop(true);
  }
});
