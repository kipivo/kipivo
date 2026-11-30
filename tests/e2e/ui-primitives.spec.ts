import { expect, test } from "@playwright/test";
import { resolve } from "node:path";

const fixture = "/test/fixtures/ui-primitives.html";
const fixtureFile = resolve("apps/web", `.${fixture}`);

test.beforeEach(async ({ page }) => {
  await page.route(`**${fixture}`, (route) => route.fulfill({ path: fixtureFile }));
});

test("component CSS follows the theme and yields to caller utilities", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  await page.goto(fixture);
  const button = page.getByRole("button", { name: "Override radius" });
  const field = page.getByRole("textbox", { name: "Name", exact: true });
  await expect(button).toHaveCSS("border-radius", "0px");
  await expect(button).toHaveCSS("background-image", /^linear-gradient/);
  await expect(button).toHaveCSS("background-color", "rgb(32, 62, 52)");
  await expect(button).not.toHaveCSS("box-shadow", "none");
  await expect(field).toHaveCSS("background-color", "rgb(27, 36, 48)");
  await page.evaluate(() => (document.documentElement.dataset.theme = "light"));
  await expect(field).toHaveCSS("background-color", "rgb(255, 255, 255)");
  await page.evaluate(() => (document.documentElement.dataset.theme = "dark"));
  await expect(field).toHaveCSS("background-color", "rgb(27, 36, 48)");
  await expect(page.getByText("Report ready", { exact: true }).locator("..")).toHaveCSS(
    "background-color",
    "rgb(27, 36, 48)",
  );
  await field.focus();
  await expect(field).toHaveCSS("border-color", "rgb(155, 195, 255)");
  await field.evaluate((node) => node.setAttribute("aria-invalid", "true"));
  await expect(field).toHaveCSS("border-color", "rgb(255, 178, 185)");
  const help = page.getByRole("button", { name: "Help" });
  await help.focus();
  await expect(page.getByRole("tooltip")).toBeVisible();
  await expect(page.getByRole("tooltip")).toHaveCSS("transition-duration", "0s");
  const evidence = page.getByRole("region", { name: "Evidence" });
  await evidence.focus();
  await page.keyboard.press("ArrowRight");
  await expect.poll(() => evidence.evaluate((node) => node.scrollLeft)).toBeGreaterThan(0);

  const secondary = page.getByRole("button", { name: "Options" });
  await expect(secondary).toHaveCSS("background-color", "rgb(27, 36, 48)");
  await secondary.hover();
  await expect(secondary).toHaveCSS("background-color", "rgb(34, 46, 59)");
  await button.hover();
  await expect(button).toHaveCSS("background-color", "rgb(32, 62, 52)");
  await page.mouse.down();
  await expect(button).toHaveCSS("scale", "none");
  await page.mouse.up();
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.mouse.down();
  await expect(button).toHaveCSS("scale", "0.97");
  await page.mouse.up();
});

test("menu highlight follows pointer and keyboard, preserving checkbox and radio choices", async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "no-preference" });
  await page.goto(fixture);
  const trigger = page.getByRole("button", { name: "Options" });
  await trigger.focus();
  await page.keyboard.press("ArrowDown");
  const menu = page.getByRole("menu");
  const inspect = menu.getByRole("menuitem", { name: "Inspect" });
  await expect(inspect).toBeFocused();
  await expect(menu).toHaveCSS("border-radius", "0px");
  await expect(menu).toHaveAttribute("data-kip-glow", "");
  await expect(inspect).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect
    .poll(() => menu.evaluate((node) => getComputedStyle(node, "::before").backgroundColor))
    .toBe("rgb(230, 239, 250)");
  const glowPosition = await menu.evaluate((node) =>
    node.style.getPropertyValue("--kip-menu-glow-y"),
  );
  const checkbox = menu.getByRole("menuitemcheckbox", { name: "Include archived" });
  await page.keyboard.press("ArrowDown");
  await expect(checkbox).toBeFocused();
  await expect
    .poll(() => menu.evaluate((node) => node.style.getPropertyValue("--kip-menu-glow-y")))
    .not.toBe(glowPosition);
  await page.keyboard.press("Space");
  await expect(checkbox).toBeChecked();
  const radio = menu.getByRole("menuitemradio", { name: "Mode B" });
  await radio.hover();
  await expect(radio).toHaveAttribute("data-highlighted", "");
  await radio.click();
  await expect(radio).toBeChecked();
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(trigger).toBeFocused();
  await trigger.press("ArrowDown");
  await expect(radio).toBeChecked();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(menu).not.toHaveAttribute("data-kip-glow");
  await expect(menu.locator("[data-highlighted]")).toHaveCSS(
    "background-color",
    "rgb(230, 239, 250)",
  );
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
});

test("overlays fit a narrow viewport and tabs move their indicator", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 650 });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto(fixture);
  const choice = page.getByRole("combobox", { name: "Choice" });
  await expect(choice).toContainText("Choose an option");
  await choice.press("ArrowDown");
  await page.getByRole("option", { name: "Beta" }).click();
  await expect(choice).toContainText("Beta");
  const indicator = page.locator(".kip-tabs-indicator");
  await expect(indicator).toBeVisible();
  const original = await indicator.evaluate((node) => node.getBoundingClientRect().left);
  await page.getByRole("tab", { name: "First tab" }).press("ArrowRight");
  await page.getByRole("tab", { name: "Second tab" }).press("Enter");
  await expect(page.getByRole("tabpanel", { name: "Second tab" })).toHaveText("Second tab content");
  await expect(page.getByRole("tabpanel", { name: "First tab" })).toBeHidden();
  await expect
    .poll(() => indicator.evaluate((node) => node.getBoundingClientRect().left))
    .toBeGreaterThan(original);
  const trigger = page.getByRole("button", { name: "Details" });
  await trigger.click();
  const popup = page.getByRole("dialog", { name: "Fixture details" });
  await expect(popup).toHaveAttribute("data-side", "top");
  await expect(popup).toBeInViewport({ ratio: 1 });
  await expect(popup).toHaveCSS("transition-property", "opacity, transform");
  await page.getByRole("button", { name: "Close details" }).click();
  await expect(popup).toBeHidden();
  await expect(trigger).toBeFocused();
});

test("toasts preserve timeouts, manual dismissal and the visible limit", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(fixture);
  await page.getByRole("button", { name: "Notify error" }).click();
  const error = page.getByText("Try again", { exact: true });
  await expect(error).toBeVisible();
  await page.getByRole("button", { name: "Notify success" }).click();
  const success = page.getByText("Saved", { exact: true });
  await expect(success).toBeVisible();
  await expect(success).toHaveCount(0, { timeout: 8_000 });
  await expect(error).toBeVisible();
  await page.keyboard.press("F6");
  await page.getByRole("button", { name: "Dismiss" }).click();
  await expect(error).toHaveCount(0);
  await page.getByRole("button", { name: "Send four notices" }).click();
  const visible = page.locator(".kip-toast:not([data-limited])");
  await expect(visible).toHaveCount(3);
  await expect(visible.first()).toHaveCSS("position", "absolute");
  await expect(page.locator(".kip-toast[data-limited]")).toHaveCSS("opacity", "0");
});
