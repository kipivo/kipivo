import { expect, test } from "@playwright/test";

test("a signed-in Prompt Link preselects a project and waits for manual dispatch", async ({
  page,
}) => {
  await page.goto("/sign-in");
  await page.getByLabel("Development username").fill("golden");
  await page.getByRole("button", { name: "Dev Login" }).click();
  await expect(page).toHaveURL(/\/console\/workspaces\/[\da-f-]{36}$/);
  const href = await page.getByRole("link", { name: "golden-repo main" }).getAttribute("href");
  const project = href?.match(/\/projects\/([\da-f-]{36})/)?.[1];
  expect(project).toBeTruthy();
  const mutations: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (path === "/rpc/tasks/create" || path === "/rpc/runs/create") mutations.push(path);
  });
  const draft = "Only prefill this test prompt.";
  await page.goto("/dispatch?" + new URLSearchParams({ project: project!, text: draft }));
  await expect(page.getByRole("combobox", { name: "Project" })).toContainText("golden-repo");
  await expect(page.getByLabel("Task prompt")).toHaveValue(draft);
  await expect(page.getByRole("button", { name: "Dispatch task" })).toBeEnabled();
  expect(mutations).toEqual([]);
});

test("an invalid Prompt Link shows a notice without signing in or dispatching", async ({
  page,
}) => {
  const errors: string[] = [];
  const rpcCalls: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error" || message.type() === "warning") errors.push(message.text());
  });
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith("/rpc/")) rpcCalls.push(path);
  });

  const response = await page.goto("/dispatch?project=missing-workspace-slug&text=fixture");
  expect(response?.status()).toBe(200);
  await expect(
    page.getByText("This dispatch link is invalid or too long. Ask for a new link."),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Dispatch task" })).toHaveCount(0);
  expect(errors).toEqual([]);
  expect(rpcCalls).toEqual([]);
});

test("a full-size Chinese draft produces a short link and survives login without dispatching", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const signIn = async () => {
    await page.getByLabel("Development username").fill("golden");
    await page.getByRole("button", { name: "Dev Login" }).click();
  };
  await page.goto("/sign-in");
  await signIn();
  await expect(page).toHaveURL(/\/console\/workspaces\/[\da-f-]{36}$/);
  const href = await page.getByRole("link", { name: "golden-repo main" }).getAttribute("href");
  const project = href?.match(/\/projects\/([\da-f-]{36})/)?.[1];
  expect(project).toBeTruthy();
  const mutations: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (["/rpc/projects/createPromptLink", "/rpc/tasks/create", "/rpc/runs/create"].includes(path))
      mutations.push(path);
  });
  await page.goto("/dispatch?" + new URLSearchParams({ project: project!, text: "Fixture draft" }));
  const prompt = page.getByLabel("Task prompt");
  await expect(prompt).toHaveValue("Fixture draft");
  const copy = page.getByRole("button", { name: "Copy dispatch link" });
  await copy.click();
  await expect(page.getByRole("button", { name: "Dispatch link copied" })).toBeVisible();
  const inline = new URL(await page.evaluate(() => navigator.clipboard.readText()));
  expect(inline.searchParams.get("text")).toBe("Fixture draft");
  expect(mutations).toEqual([]);

  const text = "测".repeat(32_000);
  await prompt.fill(text + "测");
  await expect(page.getByText("Shorten the prompt to 32,000 characters or fewer.")).toBeVisible();
  await expect(copy).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Dispatch task" })).toBeDisabled();
  expect(mutations).toEqual([]);

  await prompt.fill(text);
  expect(mutations).toEqual([]);
  const created = page.waitForResponse(
    (response) => new URL(response.url()).pathname === "/rpc/projects/createPromptLink",
  );
  await copy.click();
  expect((await created).status()).toBe(200);
  await expect(page.getByRole("button", { name: "Dispatch link copied" })).toBeVisible();
  const short = new URL(await page.evaluate(() => navigator.clipboard.readText()));
  expect(short.protocol).toBe("https:");
  expect(short.pathname).toBe("/dispatch");
  expect([...short.searchParams.keys()]).toEqual(["ref"]);
  expect(short.searchParams.get("ref")).toMatch(/^[A-Za-z0-9_-]{43}$/);

  await context.clearCookies();
  // The mock E2E host uses HTTP. Production share URLs always use HTTPS.
  await page.goto(short.pathname + short.search);
  await expect(page.getByLabel("Development username")).toBeVisible();
  expect(new URL(page.url()).search).toBe(short.search);
  await signIn();
  await expect(prompt).toHaveValue(text);
  expect(new URL(page.url()).search).toBe(short.search);
  expect(mutations).toEqual(["/rpc/projects/createPromptLink"]);
});
