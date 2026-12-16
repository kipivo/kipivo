import { expect, test } from "vitest";
import { workerBuild } from "./build-pi";

test("Standard remains the default and supports cross-compilation", () => {
  const standard = workerBuild([], "darwin-arm64");
  expect(standard.slim).toBe(false);
  expect(standard.output).toMatch(/\/assets\/darwin-arm64\/build\/worker$/);
  expect(standard.flags.slice(0, 2)).toEqual(["build", "--compile"]);
  expect(standard.flags).not.toContain("--trim");
  const cross = workerBuild(["linux-x64"], "darwin-arm64");
  expect(cross.platform).toBe("linux-amd64");
  expect(cross.flags).toContain("--target=bun-linux-x64");
});

test("Slim uses native AOT and Trim with its own output and keeps function source", () => {
  const slim = workerBuild(["--slim"], "linux-x64");
  expect(slim.output).toMatch(/\/build\/slim\/linux-amd64\/worker$/);
  expect(slim.flags.slice(0, 2)).toEqual(["compile", "--trim"]);
  expect(slim.flags).not.toContain("--no-compile-function-source");
  for (const flag of ["--minify", "--no-compile-autoload-dotenv", "--no-compile-autoload-bunfig"]) {
    expect(slim.flags).toContain(flag);
    expect(workerBuild([], "linux-x64").flags).toContain(flag);
  }
  expect(() => workerBuild(["--slim", "linux-x64"], "darwin-arm64")).toThrow("native build");
});

test("invalid options cannot silently select a different build", () => {
  for (const args of [
    ["--silim"],
    ["--slim", "--slim"],
    ["linux-arm64", "linux-x64"],
    ["../arm64"],
  ])
    expect(() => workerBuild(args, "linux-arm64")).toThrow("Usage");
});
