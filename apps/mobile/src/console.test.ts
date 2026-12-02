import { expect, test } from "bun:test";
import { assignedDevice, matchesDevice, sameDevice } from "./devices";
import {
  defaultPreferences,
  onboardingStep,
  readPreferences,
  resolveDarkTheme,
  shouldShowOnboarding,
} from "./preferences-model";

test("device filters prioritize actual assignments and separate local Runners from cloud computers", () => {
  const runners = new Map<string, { kind: "local" | "sandbox"; name: string }>([
    ["mac", { kind: "local", name: "Studio" }],
    ["linux", { kind: "local", name: "Laptop" }],
    ["cloud", { kind: "sandbox", name: "Sandbox" }],
  ]);
  const bot = { sandboxComputerId: null, preferredRunnerId: "mac" };
  const local = assignedDevice(runners, bot);
  const sandbox = assignedDevice(runners, { ...bot, sandboxComputerId: "computer" });
  expect(local).toEqual({ kind: "local", runnerId: "mac", name: "Studio" });
  expect(matchesDevice("sandbox", sandbox)).toBe(true);
  expect(matchesDevice("sandbox", assignedDevice(runners, bot, "cloud"))).toBe(true);
  expect(
    matchesDevice(
      "sandbox",
      assignedDevice(runners, { ...bot, sandboxComputerId: "computer" }, "linux"),
    ),
  ).toBe(false);
  expect(matchesDevice({ runnerId: "mac" }, local)).toBe(true);
  expect(matchesDevice({ runnerId: "linux" }, local)).toBe(false);
  expect(matchesDevice("all")).toBe(true);
  expect(matchesDevice({ runnerId: "mac" })).toBe(false);
  expect(sameDevice({ runnerId: "mac" }, { runnerId: "mac" })).toBe(true);
  expect(sameDevice({ runnerId: "mac" }, { runnerId: "linux" })).toBe(false);
});

test("saved preferences round-trip and explicit themes override system appearance", () => {
  expect(readPreferences(null)).toEqual(defaultPreferences);
  expect(readPreferences("broken json")).toEqual(defaultPreferences);
  expect(readPreferences('{"theme":"invalid","language":"fr","haptics":0}')).toEqual(
    defaultPreferences,
  );
  const preferences = {
    theme: "light" as const,
    language: "zh" as const,
    haptics: false,
    onboardingSeen: true,
  };
  expect(readPreferences(JSON.stringify(preferences))).toEqual(preferences);
  expect(resolveDarkTheme("light", "dark")).toBe(false);
  expect(resolveDarkTheme("dark", "light")).toBe(true);
  expect(resolveDarkTheme("system", "dark")).toBe(true);
  expect(resolveDarkTheme("system", null)).toBe(false);
});

test("onboarding waits for local preferences, completes or skips, and replays at the first screen", () => {
  expect(shouldShowOnboarding(defaultPreferences, false)).toBe(false);
  expect(shouldShowOnboarding(defaultPreferences, true)).toBe(true);
  expect(shouldShowOnboarding(readPreferences('{"onboardingSeen":true}'), true)).toBe(false);
  const first = onboardingStep(null, "open");
  const second = onboardingStep(first, "next");
  const third = onboardingStep(second, "next");
  expect([first, second, third, onboardingStep(third, "next")]).toEqual([0, 1, 2, null]);
  expect(onboardingStep(first, "skip")).toBeNull();
  expect(onboardingStep(third, "open")).toBe(0);
});
