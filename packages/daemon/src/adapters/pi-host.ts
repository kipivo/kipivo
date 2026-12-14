import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { McpClient, StdioTransport } from "@earendil-works/pi-mcp";
import { redactSecrets } from "@kipivo/core";
import { botMcpEligible, type PiSource } from "@kipivo/protocol/domain";
import { z } from "zod";

export type PiPackage = { kind: "stdio" | "extension" | "web"; root: string; entry: string };
export type PiCall = { id: string; name: string; args: Record<string, unknown>; schema: string };
const worker = fileURLToPath(new URL("./pi-extension-worker.js", import.meta.url));
const require = createRequire(import.meta.url);
const webEntry = require.resolve("pi-web-access/dist/mcp-cli.js");
export const webPackage: PiPackage = {
  kind: "web",
  entry: webEntry,
  root: dirname(dirname(webEntry)),
};
const output = z.object({ content: z.array(z.unknown()), isError: z.boolean().optional() });
const probe = z.object({
  tools: z.array(
    z.object({
      name: z.string(),
      description: z.string(),
      inputSchema: z.string(),
      readOnly: z.boolean(),
    }),
  ),
  skills: z.array(z.object({ name: z.string(), description: z.string(), body: z.string() })),
});

function moduleRoots(file: string) {
  const paths: string[] = [];
  for (let dir = dirname(file); dirname(dir) !== dir; dir = dirname(dir)) {
    if (dir.endsWith("/node_modules") || dir.endsWith("\\node_modules")) paths.push(dir);
  }
  return paths;
}
export async function piHost(pkg: PiPackage, signal: AbortSignal, call?: PiCall) {
  signal.throwIfAborted();
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), "kipivo-pi-")));
  const env = {
    HOME: cwd,
    USERPROFILE: cwd,
    TMPDIR: cwd,
    TEMP: cwd,
    TMP: cwd,
    PI_CODING_AGENT_DIR: join(cwd, "agent"),
    PI_SKIP_VERSION_CHECK: "1",
  };
  const native = pkg.kind === "extension";
  const entry = native ? worker : pkg.entry;
  const roots = new Set([
    cwd,
    pkg.root,
    entry,
    ...(native
      ? [
          ...moduleRoots(fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent"))),
          join(dirname(worker), "../../node_modules"),
        ]
      : pkg.kind === "web"
        ? moduleRoots(webEntry)
        : []),
  ]);
  const args = [
    "--permission",
    ...Array.from(roots, (path) => "--allow-fs-read=" + path),
    "--allow-fs-write=" + cwd,
    entry,
  ];
  try {
    if (native) {
      mkdirSync(join(cwd, ".git"));
      const data = await new Promise<string>((resolve, reject) => {
        const child = execFile(
          process.execPath,
          args,
          { cwd, env, signal, timeout: 25000, killSignal: "SIGKILL", maxBuffer: 512 * 1024 },
          (error, stdout) => (error ? reject(Error("PI_WORKER_FAILED")) : resolve(stdout)),
        );
        child.stdin?.on("error", () => {}).end(JSON.stringify({ root: pkg.entry, call }));
      });
      return call
        ? { result: output.parse(JSON.parse(data)) }
        : { catalog: probe.parse(JSON.parse(data)) };
    }
    const client = new McpClient({
      name: "kipivo",
      version: "1",
      requestTimeoutMs: 22000,
      connectTimeoutMs: 8000,
    });
    const transport = new StdioTransport({
      command: process.execPath,
      args,
      inheritEnv: false,
      cwd,
      env,
      maxMessageBytes: 1024 * 1024,
      maxStderrBytes: 4096,
    });
    const close = () => void client.close().catch(() => {});
    signal.addEventListener("abort", close, { once: true });
    try {
      await client.connect(transport);
      const tools = (await client.listTools({ signal })).map((t) => ({
        name: t.name,
        description: redactSecrets(t.description ?? "").slice(0, 400),
        inputSchema: JSON.stringify(t.inputSchema),
        readOnly: t.annotations?.readOnlyHint === true && t.annotations.destructiveHint !== true,
      }));
      signal.throwIfAborted();
      if (!call)
        return {
          catalog: {
            tools: tools.filter((t) =>
              pkg.kind === "web"
                ? ["web_search", "fetch_content"].includes(t.name)
                : botMcpEligible(t),
            ),
            skills: [],
          },
        };
      if (
        !tools.some(
          (t) =>
            t.name === call.name &&
            (pkg.kind === "web"
              ? ["web_search", "fetch_content"].includes(t.name)
              : botMcpEligible(t) && t.inputSchema === call.schema),
        )
      )
        throw Error("PI_TOOL_CHANGED");
      const params =
        pkg.kind !== "web"
          ? call.args
          : call.name === "web_search"
            ? { query: call.args.query, numResults: 5, includeContent: false }
            : { url: call.args.url, mode: "raw" };
      return { result: await client.callTool(call.name, params, { signal }) };
    } finally {
      signal.removeEventListener("abort", close);
      await client.close();
    }
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}
export function webTools(): PiSource["tools"] {
  return [
    ["web_search", "query", "Search public web pages with a short query."],
    ["fetch_content", "url", "Read one public HTTPS page."],
  ].map(([name, field, description]) => ({
    name: name!,
    description: description!,
    readOnly: true,
    inputSchema: JSON.stringify({
      type: "object",
      properties: { [field!]: { type: "string", maxLength: 512 } },
      required: [field],
      additionalProperties: false,
    }),
  }));
}
