import { expect, test } from "@playwright/test";

test("registers a UV-protected passkey and signs in with it", async ({
  page,
  context,
  baseURL,
}) => {
  const devtools = await context.newCDPSession(page);
  await devtools.send("WebAuthn.enable");
  const { authenticatorId } = await devtools.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
  try {
    const signup = await context.request.post("/api/auth/sign-up/email", {
      headers: { Origin: baseURL! },
      data: {
        name: "Passkey fixture",
        email: "passkey-fixture@example.test",
        password: "fixture-password-passkey",
      },
    });
    expect(signup.ok()).toBe(true);
    await page.goto("/console");
    await expect(page).toHaveURL(/\/console\/workspaces\/[\da-f-]{36}$/);
    await page.getByRole("link", { name: "Settings", exact: true }).click();
    await page.getByRole("tab", { name: "Security", exact: true }).click();
    const register = page.waitForResponse(
      (response) => new URL(response.url()).pathname === "/api/auth/passkey/verify-registration",
      { timeout: 15_000 },
    );
    await page.getByRole("button", { name: "Add a passkey", exact: true }).click();
    expect((await register).ok()).toBe(true);
    await expect(page.getByRole("button", { name: "Remove passkey", exact: true })).toBeVisible();
    expect(
      (await devtools.send("WebAuthn.getCredentials", { authenticatorId })).credentials,
    ).toHaveLength(1);

    await page.getByRole("button", { name: "Account", exact: true }).click();
    await page.getByRole("menuitem", { name: "Sign out", exact: true }).click();
    await page.locator("header").getByRole("link", { name: "Sign in", exact: true }).click();
    await expect(page).toHaveURL(/\/sign-in$/);
    await expect(page.getByRole("button", { name: "Sign in with a passkey" })).toBeVisible();
    const options = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/api/auth/passkey/generate-authenticate-options",
    );
    await page.getByRole("button", { name: "Sign in with a passkey" }).click();
    expect(await (await options).json()).toMatchObject({ userVerification: "required" });
    await expect(page).toHaveURL(/\/console\/workspaces\/[\da-f-]{36}$/);
    await expect(page.getByRole("heading", { name: "Projects", exact: true })).toBeVisible();
  } finally {
    await devtools
      .send("WebAuthn.removeVirtualAuthenticator", { authenticatorId })
      .catch(() => undefined);
    await devtools.detach().catch(() => undefined);
  }
});
