import { expect, test } from "bun:test";
import { expo } from "../app.json";
import { build } from "../eas.json";

test("uses a fingerprint runtime and launches offline from an embedded bundle", () => {
  expect(expo.runtimeVersion).toEqual({ policy: "fingerprint" });
  expect(expo.updates).toMatchObject({
    enabled: true,
    url: `https://u.expo.dev/${expo.extra.eas.projectId}`,
    checkAutomatically: "ON_LOAD",
    fallbackToCacheTimeout: 0,
    useEmbeddedUpdate: true,
  });
});

test("isolates EAS channels and sends the standalone APK to production", () => {
  for (const [name, profile] of Object.entries(build)) {
    expect(profile.channel).toBe(name);
    expect(profile.environment).toBe(name === "pr-preview" ? "preview" : name);
  }
  expect(build["pr-preview"]).toMatchObject({
    extends: "preview",
    developmentClient: true,
    env: { KIPIVO_PR_PREVIEW: "1" },
  });
  expect(expo.updates.requestHeaders["expo-channel-name"]).toBe(build.production.channel);
});
