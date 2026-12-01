import { expect, test } from "@playwright/test";

test("a signed-in Prompt Link preselects a project and waits for manual dispatch", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByLabel("Development username").fill("golden");
  await page.getByRole("button", { name: "Dev Login" }).click();
  await page.getByRole("link", { name: "Personal" }).click();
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
