import { expect, test } from "@playwright/test";

test("the simulated desktop shows and reopens chat history without storing it", async ({
  page,
}) => {
  await page.setViewportSize({ width: 920, height: 620 });
  await page.goto("/");
  const history = page.getByRole("navigation", { name: "Chat history" });
  await expect(history).toBeVisible();
  const editor = page.getByRole("textbox", { name: "Message" });
  await editor.fill("Browser draft");
  await editor.press("Enter");
  const log = page.getByRole("log");
  await expect(log).toContainText(/simulated/i);
  await page.getByRole("button", { name: "New chat", exact: true }).click();
  await expect(log).toHaveCount(0);
  await history.getByRole("button", { name: "Browser draft" }).click();
  await expect(log).toContainText("Browser draft");
  await page.reload();
  await expect(history).toBeVisible();
  await expect(history.getByRole("listitem")).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.length + sessionStorage.length)).toBe(0);
});

test("browser development approves a real device request and forgets it on reload", async ({
  page,
  context,
}) => {
  const site = "http://127.0.0.1:3100";
  const email = `dev-${crypto.randomUUID()}@example.test`;
  const signup = await context.request.post(site + "/api/auth/sign-up/email", {
    headers: { origin: site },
    data: { name: "Ada", email, password: crypto.randomUUID() },
  });
  expect(signup.status()).toBe(200);
  await page.goto("/");
  const signIn = page.getByRole("button", { name: "Sign in", exact: true });
  await expect(signIn).toBeEnabled();
  const opened = context.waitForEvent("page");
  await signIn.press("Enter");
  const approval = await opened;
  await approval.waitForURL(site + "/device?user_code=*");
  expect(await approval.evaluate(() => window.opener === null)).toBe(true);
  const code = await page.getByText(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/).innerText();
  await expect(approval.getByText(code)).toBeVisible();
  await approval.getByRole("button", { name: "Codes match, sign in" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText(email, { timeout: 15_000 });
  await expect(dialog).toContainText("held in memory");
  expect(await page.evaluate(() => localStorage.length + sessionStorage.length)).toBe(0);
  await page.reload();
  await expect(signIn).toBeEnabled();
  const session = await context.request.get(site + "/api/auth/get-session");
  expect((await session.json()).user.email).toBe(email);
});

test("a blocked popup still offers approval and cancellation leaves chat usable", async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.open = () => null;
  });
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto("/");
  const composer = page.getByRole("textbox");
  await composer.fill("A draft");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(
    page.getByRole("link", { name: "Open the approval page in a new tab" }),
  ).toHaveAttribute("href", /^http:\/\/127\.0\.0\.1:3100\/device\?user_code=[A-Z2-9]{8}$/);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(composer).toHaveValue("A draft");
  await expect(page.locator("footer")).toContainText("simulated");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await page.getByRole("button", { name: "Choose folder" }).click();
  await expect(page.getByRole("button", { name: "demo-project" })).toBeVisible();
  await composer.press("Enter");
  await page.getByRole("button", { name: "Stop reply" }).click();
  await expect(page.getByRole("alert")).toContainText("Stopped");
  await page.getByRole("radio", { name: "简体中文" }).check();
  await composer.fill("Test");
  await composer.press("Enter");
  await expect(page.getByRole("log")).toContainText("模拟回复");
  await page.getByRole("button", { name: "移除文件夹并开始新对话" }).click();
  await expect(page.getByRole("log")).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});
