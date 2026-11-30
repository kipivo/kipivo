import { expect, test } from "bun:test";

test("both Caddy deployments route webhook, OAuth discovery, and MCP to the control plane", async () => {
  for (const deployment of ["railway", "selfhost"]) {
    const file = await Bun.file(
      new URL(`../../../infra/${deployment}/Caddyfile`, import.meta.url),
    ).text();
    const match = file.match(/^\s*@control\s+path (.+)$/m);
    expect(match?.[1]?.split(/\s+/)).toEqual(
      expect.arrayContaining([
        "/webhooks/*",
        "/mcp",
        "/.well-known/*",
        "/api/*",
        "/ws/runner",
        "/channels/*",
      ]),
    );
    expect(file).toMatch(/handle @control \{\s*reverse_proxy [^\n]*api/i);
    expect(match?.[1]).not.toContain("/oauth/consent");
  }
});
