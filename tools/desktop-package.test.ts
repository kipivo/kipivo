import { expect, test } from "vitest";
import config from "../apps/desktop/mygo.json";
import { accountBuildFlags, patchNumber, slimProject, verifyVersion } from "./desktop-package";

test("Slim keeps the desktop identity and builds outside the Standard resource tree", () => {
  const project = slimProject(config);
  verifyVersion(config.version, project);
  expect(project.main).toBe("../..");
  expect(project.out).toBe("../slim");
  expect(project.frontendDist).toBe("../../" + config.frontendDist);
  expect(project.bindings).toBe("../../" + config.bindings);
  expect(project.buildCommand).toContain("vite build");
  expect(config.out).toBe("build");
});

test("patch order is numeric and stays on the 0.1 series", () => {
  const app = { identifier: "com.kipivo.desktop", name: "Kipivo", version: "0.1.10" };
  verifyVersion("0.1.10", app, "0.1.9");
  expect(() => verifyVersion("0.1.10", app, "0.1.11")).toThrow();
  expect(() => verifyVersion("0.1.10", { ...app, identifier: "wrong" })).toThrow();
  expect(() => verifyVersion("0.1.10", { ...app, name: "wrong" })).toThrow();
  expect(() => verifyVersion("0.1.9", app)).toThrow();
  for (const invalid of ["0.1.01", "0.1.1-dev", "0.2.0", "1.0.0"])
    expect(() => patchNumber(invalid)).toThrow();
});

test("package builds accept only a standalone HTTPS account origin", () => {
  expect(accountBuildFlags(undefined, "-s")).toBe("-s");
  expect(accountBuildFlags("https://api.kipivo.com/", "-s")).toBe(
    "-s -X main.packagedAccountURL=https://api.kipivo.com",
  );
  for (const value of [
    "http://api.example.invalid",
    "https://user@example.invalid",
    "https://example.invalid/path",
    "https://example.invalid?query",
    "https://example.invalid -X other=value",
  ])
    expect(() => accountBuildFlags(value)).toThrow("KIPIVO_BUILD_ACCOUNT_URL");
});
