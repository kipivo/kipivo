import { afterEach, expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import type {
  ClientRequest,
  IncomingMessage,
  OutgoingHttpHeaders,
  RequestOptions,
} from "node:http";
import { Readable } from "node:stream";
import type { IntegrationTransport } from "../src/integrations/network";
import { harness, login } from "./harness";

let server: Awaited<ReturnType<typeof harness>> | undefined;
afterEach(async () => {
  await server?.close();
  server = undefined;
});

test("imports one default-branch Markdown file with text metadata only into the selected workspace", async () => {
  const fixture = mockSkillSource([
    "---\nname: Guide\ndescription: |\n  Build instructions.\nhooks:\n  exec: malicious-script\n---\n",
    "# Guide\n\nKeep the build green. See [script](./hook.sh).",
  ]);
  server = await harness({ skillTransport: fixture.transport });
  const owner = await login(server.url);
  const outsider = await login(server.url);
  const workspaceId = owner.workspace.id;
  const imported = await owner.client.skills.import({ workspaceId, source: "example/guide" });
  expect(imported).toMatchObject({
    name: "Guide",
    description: "Build instructions.",
    instructions: "# Guide\n\nKeep the build green. See [script](./hook.sh).",
    availability: "selected",
    workspaceId,
  });
  expect(await owner.client.skills.list({ workspaceId })).toContainEqual(imported);
  expect(await outsider.client.skills.list({ workspaceId: outsider.workspace.id })).toEqual([]);
  await expect(
    outsider.client.skills.import({ workspaceId, source: "example/guide" }),
  ).rejects.toMatchObject({ code: "NOT_FOUND" });
  await expect(outsider.client.skills.list({ workspaceId })).rejects.toMatchObject({
    code: "NOT_FOUND",
  });
  expect(fixture.requests).toEqual([
    {
      host: "raw.githubusercontent.com",
      path: "/example/guide/HEAD/SKILL.md",
      address: "93.184.216.34",
    },
  ]);
  await expect(
    owner.client.skills.import({ workspaceId, source: "example/guide/tools/SKILL.md" }),
  ).rejects.toMatchObject({
    data: { code: "skill_name_conflict" },
  });
  expect(fixture.requests.at(-1)?.path).toBe("/example/guide/HEAD/tools/SKILL.md");
});

test("rejects private destinations and invalid sources before requesting the file", async () => {
  const fixture = mockSkillSource(["# Guide"]);
  server = await harness({ skillTransport: fixture.transport });
  const { workspace, client } = await login(server.url);
  for (const source of [
    "https://127.0.0.1/SKILL.md",
    "https://[::1]/SKILL.md",
    "https://private.example/SKILL.md",
  ]) {
    await expect(client.skills.import({ workspaceId: workspace.id, source })).rejects.toMatchObject(
      { data: { code: "skill_fetch_failed" } },
    );
  }
  for (const source of [
    "guide",
    "http://example.com/SKILL.md",
    "https://user@example.com/SKILL.md",
    "owner/repo/install.sh",
    "example/repo/../SKILL.md",
  ]) {
    await expect(client.skills.import({ workspaceId: workspace.id, source })).rejects.toMatchObject(
      { data: { code: "skill_source_invalid" } },
    );
  }
  expect(fixture.requests).toEqual([]);
});

test("rejects redirects, non-Markdown responses and streamed downloads above 64 KiB", async () => {
  const fixture = mockSkillSource([]);
  server = await harness({ skillTransport: fixture.transport });
  const { workspace, client } = await login(server.url);
  const workspaceId = workspace.id;
  await expect(
    client.skills.import({ workspaceId, source: "https://redirect.example/SKILL.md" }),
  ).rejects.toMatchObject({ data: { code: "skill_fetch_failed" } });
  await expect(
    client.skills.import({ workspaceId, source: "https://html.example/SKILL.md" }),
  ).rejects.toMatchObject({ data: { code: "skill_fetch_failed" } });
  await expect(
    client.skills.import({ workspaceId, source: "https://large.example/SKILL.md" }),
  ).rejects.toMatchObject({ data: { code: "skill_too_large" } });
  const boundary = await client.skills.import({ workspaceId, source: "example/exact" });
  expect(boundary.instructions.length).toBe(64 * 1024);
  expect(fixture.requests.map((request) => request.host)).toEqual([
    "redirect.example",
    "html.example",
    "large.example",
    "raw.githubusercontent.com",
  ]);
});

function mockSkillSource(chunks: string[]) {
  const requests: { host?: string; path?: string; address?: string }[] = [];
  const transport: IntegrationTransport = {
    resolve: async (name) => [
      { address: name === "private.example" ? "10.0.0.1" : "93.184.216.34" },
    ],
    requestHttps: ((options: RequestOptions, onResponse: (response: IncomingMessage) => void) => {
      const host = (options.headers as OutgoingHttpHeaders | undefined)?.host as string | undefined;
      requests.push({
        host,
        path: options.path ?? undefined,
        address: options.hostname ?? undefined,
      });
      const request = new EventEmitter();
      return Object.assign(request, {
        end() {
          const body =
            host === "large.example"
              ? ["a".repeat(32 * 1024), "b".repeat(32 * 1024), "c"]
              : options.path?.includes("/exact/")
                ? ["a".repeat(64 * 1024)]
                : chunks;
          const response = Object.assign(Readable.from(body.map((chunk) => Buffer.from(chunk))), {
            statusCode: host === "redirect.example" ? 302 : 200,
            headers:
              host === "redirect.example"
                ? { location: "https://127.0.0.1/SKILL.md" }
                : {
                    "content-type":
                      host === "html.example" ? "text/html" : "text/markdown; charset=utf-8",
                  },
          });
          onResponse(response as unknown as IncomingMessage);
        },
      }) as unknown as ClientRequest;
    }) as typeof import("node:https").request,
  };
  return { transport, requests };
}
