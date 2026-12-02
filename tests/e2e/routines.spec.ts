import { expect, test } from "@playwright/test";

test("Workspace Routines workbench creates, updates, and deletes a routine from a template", async ({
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

  const workspaceId = new URL(page.url()).pathname.split("/").at(-1)!;
  const botId = "01942f01-0000-7000-8000-0000000000aa";
  const projectId = "01942f01-0000-7000-8000-0000000000bb";
  const routineId = "01942f01-0000-7000-8000-0000000000cc";

  let storedRoutine: {
    id: string;
    botId: string;
    botName: string;
    name: string;
    cron: string;
    timezone: string;
    prompt: string;
    mode: "alongside" | "in_chat";
    enabled: boolean;
    onlyNotifyOnChange: boolean;
    endsAt: string | null;
    nextRunAt: string | null;
    lastRunAt: string | null;
    createdAt: string;
    updatedAt: string;
  } | null = null;

  await page.route("**/rpc/bots/list", (route) =>
    route.fulfill({
      json: {
        json: [
          {
            id: botId,
            workspaceId,
            name: "Repo Patrol Bot",
            rolePrompt: "",
            runtimeMode: "local",
            defaultProjectId: projectId,
            defaultExecutor: "codex",
            defaultModel: null,
            defaultApprovalMode: null,
            pinnedAt: null,
            snoozedUntil: null,
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:00.000Z",
          },
        ],
      },
    }),
  );

  await page.route("**/rpc/routines/listWorkspace", (route) =>
    route.fulfill({
      json: {
        json: {
          routines: storedRoutine ? [storedRoutine] : [],
          reports: [],
        },
      },
    }),
  );

  await page.route("**/rpc/routines/create", async (route) => {
    const body = route.request().postDataJSON()?.json ?? {};
    storedRoutine = {
      id: routineId,
      botId: body.botId,
      botName: "Repo Patrol Bot",
      name: body.name,
      cron: body.cron,
      timezone: body.timezone,
      prompt: body.prompt,
      mode: body.mode,
      enabled: body.enabled,
      onlyNotifyOnChange: body.onlyNotifyOnChange,
      endsAt: body.endsAt ?? null,
      nextRunAt: "2026-01-02T09:00:00.000Z",
      lastRunAt: null,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
    const { botName: _botName, ...routinePayload } = storedRoutine;
    return route.fulfill({ json: { json: routinePayload } });
  });

  await page.route("**/rpc/routines/update", async (route) => {
    const body = route.request().postDataJSON()?.json ?? {};
    if (storedRoutine) {
      storedRoutine = {
        ...storedRoutine,
        ...(body.enabled !== undefined ? { enabled: body.enabled } : {}),
        ...(body.name !== undefined ? { name: body.name } : {}),
      };
    }
    const { botName: _botName, ...routinePayload } = storedRoutine!;
    return route.fulfill({ json: { json: routinePayload } });
  });

  await page.route("**/rpc/routines/remove", (route) => {
    storedRoutine = null;
    return route.fulfill({ json: { json: {} } });
  });

  await page.getByRole("link", { name: "Routines", exact: true }).click();
  await page.waitForURL(/\/console\/workspaces\/[\da-f-]{36}\/routines$/);

  await expect(page.getByRole("heading", { name: "Schedule tasks" })).toBeVisible();
  await page.getByRole("button", { name: /Daily PR & commit digest/ }).click();

  const form = page.getByRole("form", { name: "Add routine" });
  await expect(form.getByLabel("Name")).toHaveValue("Daily PR & commit digest");
  await expect(form.getByLabel("Cron schedule")).toHaveValue("0 9 * * 1-5");

  await form.getByRole("button", { name: "Every 6 hours" }).click();
  await expect(form.getByLabel("Cron schedule")).toHaveValue("0 */6 * * *");

  await form.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("heading", { name: "Daily PR & commit digest" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Pause", exact: true })).toBeVisible();

  await page.getByRole("button", { name: "Pause", exact: true }).click();
  await expect(page.getByRole("button", { name: "Enable", exact: true })).toBeVisible();

  await page.getByRole("button", { name: "Delete routine" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete routine" }).click();
  await expect(page.getByRole("heading", { name: "Schedule tasks" })).toBeVisible();
});
