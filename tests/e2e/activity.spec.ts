import { expect, test } from "@playwright/test";

test("Agent Inbox filters personal run results without consuming unread notifications", async ({
  page,
  context,
  baseURL,
}) => {
  const login = await context.request.post("/api/auth/dev-login", {
    headers: { Origin: baseURL! },
    data: { username: "golden" },
  });
  expect(login.ok()).toBe(true);
  await page.goto("/console");
  await page.waitForURL(/\/console\/workspaces\/[\da-f-]{36}$/);
  const targetPath = new URL(page.url()).pathname + "/activity";
  const mutations: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith("/rpc/notifications/mark")) mutations.push(path);
  });
  await page.route("**/rpc/notifications/list", (route) =>
    route.fulfill({
      json: {
        json: {
          items: ["run_completed", "run_failed", "budget_alert"].map((kind, index) => ({
            id: `01942f01-0000-7000-8000-00000000000${index}`,
            kind,
            title: kind,
            body: `Fixture ${kind}`,
            targetPath,
            readAt: null,
            createdAt: "2026-01-01T00:00:00.000Z",
          })),
          unread: 3,
          nextCursor: null,
        },
      },
    }),
  );
  await page.getByRole("link", { name: "Activity", exact: true }).click();
  await page.getByRole("tab", { name: "Done", exact: true }).click();
  const results = page.getByRole("tabpanel");
  await expect(results.getByText("Fixture run_completed", { exact: true })).toBeVisible();
  await expect(results.getByText("Fixture run_failed", { exact: true })).toBeVisible();
  await expect(results.getByText("Fixture budget_alert", { exact: true })).toHaveCount(0);
  await page.getByRole("tab", { name: "Running", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Active runs" })).toBeVisible();
  await page.getByRole("tab", { name: "Needs you", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Pending approvals" })).toBeVisible();
  expect(mutations).toEqual([]);
});

test("Sidebar notifications open on hover as a floating popover and mark all read", async ({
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
  const targetPath = new URL(page.url()).pathname + "/activity";
  let markedAll = false;
  await page.route("**/rpc/notifications/list", (route) =>
    route.fulfill({
      json: {
        json: {
          items: [
            {
              id: "01942f01-0000-7000-8000-000000000010",
              kind: "run_completed",
              title: "run_completed",
              body: "Build passed on main",
              targetPath,
              readAt: markedAll ? "2026-01-01T00:01:00.000Z" : null,
              createdAt: "2026-01-01T00:00:00.000Z",
            },
          ],
          unread: markedAll ? 0 : 1,
          nextCursor: null,
        },
      },
    }),
  );
  await page.route("**/rpc/notifications/markAllRead", (route) => {
    markedAll = true;
    return route.fulfill({ json: { json: {} } });
  });
  await page.reload();

  const bell = page.getByRole("button", { name: "Notifications", exact: true });
  await expect(bell).toBeVisible();
  await bell.hover();
  const popover = page.locator('[data-slot="popover-content"]');
  await expect(popover).toBeVisible();
  await expect(popover.getByText("Run completed", { exact: true })).toBeVisible();
  await expect(popover.getByText("Build passed on main", { exact: true })).toBeVisible();
  await popover.getByRole("button", { name: "Mark all as read", exact: true }).click();
  await expect.poll(() => markedAll).toBe(true);
});
