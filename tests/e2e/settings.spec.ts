import { expect, test } from "@playwright/test";

test("Settings opens General by default and preserves Memory deep links", async ({
  page,
  context,
  baseURL,
}) => {
  const headers = { Origin: baseURL! };
  const login = await context.request.post("/api/auth/dev-login", {
    headers,
    data: { username: "settings-fixture" },
  });
  expect(login.ok()).toBe(true);
  await page.goto("/console");
  await page.getByRole("link", { name: "Personal", exact: true }).click();
  await page.waitForURL(/\/console\/workspaces\/[\da-f-]{36}$/);
  const workspaceId = new URL(page.url()).pathname.split("/").at(-1);
  const content = "Memory settings deep-link fixture";
  const created = await context.request.post("/rpc/memories/create", {
    headers,
    data: { json: { workspaceId, scope: "workspace", content } },
  });
  expect(created.ok()).toBe(true);
  const {
    json: { id },
  } = await created.json();
  await page.getByRole("link", { name: "Settings", exact: true }).click();
  await expect(page.getByRole("tab", { name: "General" })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("tab", { name: "Team" })).toHaveCount(0);
  const account = page
    .locator("form")
    .filter({ has: page.getByRole("heading", { name: "Account defaults" }) });
  const approval = account.getByRole("combobox", { name: "Default approval mode" });
  await expect(approval).toHaveText("Use default");
  await approval.click();
  await page.getByRole("option", { name: "Always ask", exact: true }).click();
  const saved = page.waitForResponse(
    (response) => new URL(response.url()).pathname === "/rpc/settings/saveAccount",
  );
  await account.getByRole("button", { name: "Save settings" }).click();
  expect((await saved).status()).toBe(200);
  await page.reload();
  await expect(approval).toHaveText("Always ask");
  await expect(page.locator("select")).toHaveCount(0);
  await page.getByRole("tab", { name: "Billing & Usage" }).click();
  await expect(page.getByRole("heading", { name: "Estimated model usage" })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Workspace usage", exact: true })).toBeVisible();
  const settings = new URL(page.url()).pathname;
  for (const suffix of [`?focus=memory:${id}`, `#memory-${id}`]) {
    await page.goto(settings + suffix);
    await expect(page.getByRole("tab", { name: "Data", exact: true })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    const memory = page.getByRole("region", { name: "Memory", exact: true });
    await expect(memory.getByText(content, { exact: true })).toBeVisible();
    await expect(memory).toBeFocused();
  }
});
