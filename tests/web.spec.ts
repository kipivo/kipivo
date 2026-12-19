import { expect, test } from "@playwright/test";

test("a new account survives reload and can sign out and sign back in", async ({ page }) => {
  const email = `web-${crypto.randomUUID()}@example.test`;
  const password = crypto.randomUUID();
  const signIn = page.getByRole("button", { name: "Sign in", exact: true });
  const create = page.getByRole("button", { name: "Create account" });
  const emailField = page.getByLabel("Email", { exact: true });
  const passwordField = page.getByLabel("Password", { exact: true });
  const welcome = page.getByRole("heading", { name: "Welcome, Ada" });

  const favicon = await page.request.get("/favicon.svg");
  expect(favicon.ok()).toBeTruthy();
  expect(favicon.headers()["content-type"]).toContain("image/svg+xml");
  await page.goto("/");
  await expect(signIn).toBeEnabled();
  await create.click();
  await page.getByLabel("Name", { exact: true }).fill("Ada");
  await emailField.fill(email);
  await passwordField.fill(password);
  await create.click();
  await expect(welcome).toBeVisible();
  await expect(page.getByText(email)).toBeVisible();

  await page.reload();
  await expect(welcome).toBeVisible();
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(signIn).toBeEnabled();
  await page.reload();
  await expect(signIn).toBeEnabled();

  await emailField.fill(email);
  await passwordField.fill("incorrect-password");
  await signIn.click();
  await expect(page.getByRole("alert")).toContainText("email or password is incorrect");
  await passwordField.fill(password);
  await signIn.click();
  await expect(welcome).toBeVisible();
});

test("mobile sign-up fits and remembers appearance choices", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 720 });
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Sign in" })).toBeEnabled();
  const dark = page.getByRole("radio", { name: "Dark" });
  await dark.check();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.reload();
  await expect(dark).toBeChecked();
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByRole("heading", { name: "Create your account" })).toBeVisible();
  await page.getByRole("button", { name: "Show password" }).click();
  await expect(page.getByLabel("Password", { exact: true })).toHaveAttribute("type", "text");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  await page.getByRole("radio", { name: "System" }).check();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
});
