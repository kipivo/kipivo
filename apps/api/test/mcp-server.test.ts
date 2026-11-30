import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { harness, post, scenario, testOrigin } from "./harness";

test("MCP uses explicit workspace consent, S256 and exact granted scopes", async () => {
  const app = await harness();
  try {
    const owner = await scenario(app.url);
    const outsider = await scenario(app.url);
    const redirectUri = "http://127.0.0.1:8765/callback";
    const resource = testOrigin + "/mcp";
    const metadata = await fetch(new URL("/.well-known/oauth-protected-resource/mcp", app.url));
    expect(await metadata.json()).toMatchObject({
      resource,
      scopes_supported: ["read:runs", "write:dispatch"],
    });
    const serverMetadata = await fetch(new URL("/.well-known/oauth-authorization-server", app.url));
    expect(await serverMetadata.json()).toMatchObject({
      code_challenge_methods_supported: ["S256"],
    });
    const registration = await post(app.url, "/api/auth/oauth2/register", {
      client_name: "Mock desktop client",
      redirect_uris: [redirectUri],
      token_endpoint_auth_method: "none",
      application_type: "native",
      scope: "read:runs write:dispatch",
      grant_types: ["authorization_code"],
      response_types: ["code"],
    });
    if (registration.status !== 201)
      throw new Error(`Registration failed: ${await registration.text()}`);
    const { client_id: clientId } = await registration.json();
    const verifier = createHash("sha256").update("offline PKCE fixture").digest("base64url");
    async function flow(scope: string) {
      const url = new URL("/api/auth/oauth2/authorize", app.url);
      url.search = new URLSearchParams({
        response_type: "code",
        client_id: clientId,
        redirect_uri: redirectUri,
        resource,
        scope,
        state: "mock-state",
        code_challenge: createHash("sha256").update(verifier).digest("base64url"),
        code_challenge_method: "S256",
        prompt: "consent",
      }).toString();
      const response = await fetch(url, { headers: { cookie: owner.cookie }, redirect: "manual" });
      expect(response.status).toBe(302);
      const consent = new URL(response.headers.get("location")!, testOrigin);
      expect(consent.pathname).toBe("/oauth/consent");
      const info = new URL("/api/auth/kipivo/mcp-consent", app.url);
      info.searchParams.set("query", consent.search.slice(1));
      const details = await fetch(info, { headers: { cookie: owner.cookie } });
      expect(await details.json()).toMatchObject({
        clientName: "Mock desktop client",
        workspaceName: owner.workspace.name,
        scopes: scope.split(" "),
      });
      const approve = (origin: string, decision: string) =>
        fetch(new URL("/api/mcp-consent", app.url), {
          method: "POST",
          headers: { origin, cookie: owner.cookie },
          redirect: "manual",
          body: new URLSearchParams({ oauth_query: consent.search.slice(1), decision }),
        });
      expect((await approve("https://outside.invalid", "allow")).status).toBe(403);
      const granted = await approve(testOrigin, "allow");
      expect(granted.status).toBe(303);
      const returned = new URL(granted.headers.get("location")!);
      expect(returned.origin).toBe(new URL(redirectUri).origin);
      expect(returned.searchParams.get("state")).toBe("mock-state");
      const code = returned.searchParams.get("code");
      expect(code).toBeTruthy();
      const token = await fetch(new URL("/api/auth/oauth2/token", app.url), {
        method: "POST",
        body: new URLSearchParams({
          grant_type: "authorization_code",
          client_id: clientId,
          code: code!,
          redirect_uri: redirectUri,
          code_verifier: verifier,
          resource,
        }),
      });
      expect(token.status).toBe(200);
      return (await token.json()).access_token as string;
    }
    const read = await flow("read:runs");
    const request = (token: string, method: string, params?: object) =>
      post(
        app.url,
        "/mcp",
        { jsonrpc: "2.0", id: 1, method, ...(params && { params }) },
        { authorization: `Bearer ${token}`, accept: "application/json, text/event-stream" },
      );
    const tools = await request(read, "tools/list");
    expect(tools.status).toBe(200);
    expect((await tools.json()).result.tools.map((tool: { name: string }) => tool.name)).toEqual([
      "list_projects",
      "list_runs",
      "get_run_diff",
      "dispatch_task",
    ]);
    const readProjects = await request(read, "tools/call", {
      name: "list_projects",
      arguments: {},
    });
    expect(JSON.stringify(await readProjects.json())).toContain(owner.project.id);
    expect(
      (
        await request(read, "tools/call", {
          name: "list_projects",
          arguments: { workspaceId: outsider.workspace.id },
        })
      ).status,
    ).toBe(403);
    expect(
      (await request(read, "tools/call", { name: "dispatch_task", arguments: {} })).status,
    ).toBe(403);
    const write = await flow("write:dispatch");
    const dispatch = (projectId: string) =>
      request(write, "tools/call", {
        name: "dispatch_task",
        arguments: { projectId, title: "Mock task", prompt: "Fixture only", executor: "mock" },
      });
    expect((await dispatch(outsider.project.id)).status).toBe(403);
    const sent = await dispatch(owner.project.id);
    expect(sent.status).toBe(200);
    expect(JSON.parse((await sent.json()).result.content[0].text)).toMatchObject({
      status: "queued",
    });
    expect((await request("fake-token", "tools/list")).status).toBe(401);
  } finally {
    await app.close();
  }
});
