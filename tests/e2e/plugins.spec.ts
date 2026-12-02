import { expect, test } from "@playwright/test";

test("Plugins placeholder page navigates from sidebar, filters catalog, and switches to Skills", async ({
  page,
  context,
  baseURL,
}) => {
  const login = await context.request.post("/api/auth/dev-login", {
    headers: { Origin: baseURL! },
    data: { username: "golden" },
  });
  expect(login.ok()).toBe(true);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/console");
  await page.waitForURL(/\/console\/workspaces\/[\da-f-]{36}$/);

  await page.getByRole("link", { name: "Plugins", exact: true }).click();
  await page.waitForURL(/\/console\/workspaces\/[\da-f-]{36}\/plugins$/);

  await expect(page.getByRole("heading", { name: "Plugins", exact: true })).toBeVisible();
  await expect(page.getByText("Coming soon", { exact: true })).toBeVisible();
  await expect(page.getByText("GitHub", { exact: true })).toBeVisible();

  await page.getByRole("searchbox", { name: "Search plugins" }).fill("Sentry");
  await expect(page.getByText("Sentry", { exact: true })).toBeVisible();
  await expect(page.getByText("GitHub", { exact: true })).toHaveCount(0);

  await page.getByRole("button", { name: "Skills" }).click();
  await expect(page.getByRole("heading", { name: "Skills", exact: true })).toBeVisible();
});
