import { expect, test } from "@playwright/test";

test("operations pages and endpoints are forbidden without the environment grant", async ({
  context,
  request,
  baseURL,
}) => {
  const paths = ["/ops", "/ops/accounts", "/ops/audit", "/api/ops/overview"];
  for (const path of paths) expect((await request.get(path)).status()).toBe(403);
  const signIn = await context.request.post("/api/auth/dev-login", {
    headers: { Origin: baseURL! },
    data: { username: "golden" },
  });
  expect(signIn.ok()).toBe(true);
  for (const path of paths) expect((await context.request.get(path)).status()).toBe(403);
});
