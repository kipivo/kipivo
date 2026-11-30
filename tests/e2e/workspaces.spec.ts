import { expect, test } from "@playwright/test";

test("creates a team and accepts its invitation after signing into the matching account", async ({
  baseURL,
  browser,
  context,
  page,
}) => {
  const duplicateKeyWarnings: string[] = [];
  const watchKeys = (target: typeof page) => {
    target.on("console", (message) => {
      if (message.text().includes("same key")) duplicateKeyWarnings.push(message.text());
    });
  };
  watchKeys(page);
  const login = await context.request.post("/api/auth/dev-login", {
    headers: { Origin: baseURL! },
    data: { username: "team-owner" },
  });
  expect(login.ok()).toBe(true);
  await page.goto("/console");
  await page.getByRole("link", { name: "Personal", exact: true }).click();
  const createTrigger = page.getByRole("button", { name: "New workspace" });
  await createTrigger.click();
  const create = page.getByRole("dialog", { name: "New workspace" });
  const name = create.getByLabel("Workspace name");
  await expect(name).toBeFocused();
  await name.fill("Discard this draft");
  await page.keyboard.press("Escape");
  await expect(create).toBeHidden();
  await expect(createTrigger).toBeFocused();
  await createTrigger.click();
  await expect(name).toHaveValue("");
  await name.fill("Design team");
  await create.getByRole("button", { name: "New workspace" }).click();
  await expect(create).toBeHidden();
  const teamPath = new URL(page.url()).pathname;
  await page.getByRole("link", { name: "Settings", exact: true }).click();
  await page.getByLabel("Invitee email").fill("team-invitee@kipivo-dev.invalid");
  await page.getByRole("button", { name: "Create invitation" }).click();
  const link = page.getByRole("textbox", { name: "Workspace invitation" });
  await expect(link).toBeVisible();

  const recipient = await browser.newContext({ baseURL });
  try {
    const invited = await recipient.newPage();
    watchKeys(invited);
    const url = await link.inputValue();
    const response = await invited.goto(url);
    expect(response?.headers()["referrer-policy"]).toBe("no-referrer");
    await expect(invited).toHaveURL(/\/sign-in\?invite=/);
    await invited.getByLabel("Development username").fill("team-invitee");
    await invited.getByRole("button", { name: "Dev Login" }).click();
    await expect(invited).toHaveURL(url);
    await invited.getByRole("button", { name: "Accept invitation" }).click();
    await expect(invited).toHaveURL(teamPath);
    const workspaces = invited.getByRole("combobox", { name: "Workspace", exact: true });
    await expect(workspaces.locator("option:checked")).toHaveText("Design team");
    await invited.getByRole("link", { name: "Settings", exact: true }).click();
    await expect(invited.getByRole("heading", { name: "Members and invitations" })).toBeVisible();
    await expect(invited.getByRole("button", { name: "Create invitation" })).toHaveCount(0);
    expect(duplicateKeyWarnings).toEqual([]);
  } finally {
    await recipient.close();
  }
});
