import { expect, test } from "@playwright/test";

const providers = {
  emailPassword: true,
  allowSignup: true,
  github: false,
  devLogin: false,
  passwordReset: false,
};
const search = {
  returnTo: "device",
  invite: "a".repeat(43),
  backup: "01942f01-0000-7000-8000-000000000001",
};

test("homepage links to auth and sign-up preserves continuation and validates passwords", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.locator("form")).toHaveCount(0);
  const closing = page.getByRole("region", { name: "Get started with Kipivo" });
  await expect(closing.getByRole("link", { name: "Sign in", exact: true })).toHaveAttribute(
    "href",
    "/sign-in",
  );
  await expect(closing.getByRole("link", { name: "Create account" })).toHaveAttribute(
    "href",
    "/sign-up",
  );
  await page.locator("header").getByRole("link", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(/\/sign-in$/);

  const query = new URLSearchParams(search);
  await page.goto(`/sign-in?${query}`);
  const password = page.getByLabel("Password", { exact: true });
  await page.getByRole("button", { name: "Show password" }).click();
  await expect(password).toHaveAttribute("type", "text");
  await page.getByRole("button", { name: "Hide password" }).click();
  await expect(password).toHaveAttribute("type", "password");
  await page.getByRole("link", { name: "Create account" }).click();
  await expect(page).toHaveURL(`/sign-up?${query}`);
  await expect(page.getByLabel("Display name (optional)")).toBeEditable();
  await expect(page.getByText("Use at least 12 characters.")).toBeVisible();
  await password.fill("fixture-password-2026");
  await expect(page.getByText("At least 12 characters entered.")).toBeVisible();
  const confirmation = page.getByLabel("Confirm password");
  await confirmation.fill("different-password");
  await expect(confirmation).toHaveAttribute("aria-invalid", "true");
  await expect(page.getByText("Passwords do not match.")).toBeVisible();
  await confirmation.fill("fixture-password-2026");
  await expect(page.getByText("Passwords do not match.")).toBeHidden();
  await page.getByRole("link", { name: "Sign in to an existing account" }).click();
  await expect(page).toHaveURL(`/sign-in?${query}`);
});

test("disabled signup and email reset show a path back to sign-in", async ({ page }) => {
  await page.route("**/api/auth/providers", (route) =>
    route.fulfill({
      json: { ...providers, allowSignup: false },
    }),
  );
  await page.goto("/sign-in");
  await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Create account" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Forgot password?" })).toHaveCount(0);
  await page.goto("/sign-up?returnTo=device");
  await expect(page.getByText("Email registration is closed on this instance.")).toBeVisible();
  await expect(page.getByRole("link", { name: "Sign in to an existing account" })).toHaveAttribute(
    "href",
    "/sign-in?returnTo=device",
  );
  await page.goto("/forgot-password");
  await expect(
    page.getByText("Email password reset is unavailable on this instance."),
  ).toBeVisible();
  await expect(page.getByRole("link", { name: "Back to sign in" })).toHaveAttribute(
    "href",
    "/sign-in",
  );
});

test("password reset handles a request and removes the token after completion", async ({
  page,
}) => {
  await page.route("**/api/auth/providers", (route) =>
    route.fulfill({
      json: { ...providers, passwordReset: true },
    }),
  );
  await page.route("**/api/auth/request-password-reset", async (route) => {
    expect(route.request().postDataJSON()).toEqual({ email: "reset@example.test" });
    await route.fulfill({ json: { status: true } });
  });
  await page.goto("/sign-in");
  await page.getByRole("link", { name: "Forgot password?" }).click();
  await expect(page).toHaveURL("/forgot-password");
  await page.getByLabel("Email").fill("reset@example.test");
  await page.getByRole("button", { name: "Send reset link" }).click();
  await expect(
    page.getByText("If the address has an account, a reset link will be sent."),
  ).toBeVisible();

  const password = "new-fixture-password";
  await page.route("**/api/auth/reset-password", async (route) => {
    expect(route.request().postDataJSON()).toEqual({ token: "fixture", newPassword: password });
    await route.fulfill({ json: { status: true } });
  });
  await page.goto("/reset-password?token=fixture");
  await page.getByLabel("New password", { exact: true }).fill(password);
  await page.getByLabel("Confirm password").fill(password);
  await page.getByRole("button", { name: "Reset password" }).click();
  await expect(
    page.getByText("Your password changed. Sign in with your new password."),
  ).toBeVisible();
  await expect(page).toHaveURL("/reset-password");
  await page.getByRole("link", { name: "Back to sign in" }).click();
  await expect(page).toHaveURL("/sign-in");
});

test("two-factor resumes the original target after a failed code and recovery retry", async ({
  page,
}) => {
  let pending = false;
  await page.route("**/api/auth/kipivo/factor-challenge", (route) =>
    route.fulfill({ json: { pending } }),
  );
  await page.route("**/api/auth/sign-in/email", (route) => {
    pending = true;
    return route.fulfill({ json: { twoFactorRedirect: true } });
  });
  await page.route("**/api/auth/two-factor/verify-totp", async (route) => {
    expect(route.request().postDataJSON()).toEqual({ code: "000000" });
    await route.fulfill({ status: 401, json: { code: "INVALID_CODE" } });
  });
  await page.route("**/api/auth/two-factor/verify-backup-code", async (route) => {
    expect(route.request().postDataJSON()).toEqual({ code: "fixture-recovery" });
    pending = false;
    await route.fulfill({ json: { status: true } });
  });
  await page.route("**/device", (route) => route.fulfill({ body: "Device continuation" }));

  await page.goto("/two-factor?returnTo=device");
  await expect(
    page.getByText("There is no active verification request. Sign in to start again."),
  ).toBeVisible();
  await page.getByRole("link", { name: "Back to sign in" }).click();
  await expect(page).toHaveURL("/sign-in?returnTo=device");
  await page.getByLabel("Email").fill("factor@example.test");
  await page.getByLabel("Password", { exact: true }).fill("fixture-password");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL("/two-factor?returnTo=device");
  await page.getByLabel("Authenticator code").fill("000000");
  await page.getByRole("button", { name: "Verify", exact: true }).click();
  await expect(page.getByRole("alert")).toHaveText(
    "Verification failed. Check the code and try again.",
  );

  // A browser OAuth return arrives at sign-in with the pending challenge cookie already set.
  await page.goto("/sign-in?returnTo=device");
  await expect(page).toHaveURL("/two-factor?returnTo=device");
  await page.getByRole("button", { name: "Use a recovery code" }).click();
  await page.getByLabel("Recovery code").fill("fixture-recovery");
  await page.getByRole("button", { name: "Verify", exact: true }).click();
  await expect(page).toHaveURL("/device");
});
