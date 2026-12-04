import fixture from "@kipivo/protocol/fixtures/console.json";
import { expect, test } from "bun:test";
import { diffLineStyle, parseChecks } from "./review-artifacts";

test("decodes actual M2 checks, including [] and error outputs", () => {
  const checksArtifact = fixture.artifacts.find(({ kind }) => kind === "checks");
  expect(checksArtifact).toBeDefined();
  expect(parseChecks(checksArtifact?.content ?? "")).toMatchObject([
    { name: "docs", status: "passed", exitCode: 0 },
    { name: "format", status: "passed", exitCode: 0 },
  ]);
  expect(parseChecks("[]")).toEqual([]);
  expect(
    parseChecks(
      '[{"name":"slow","status":"timeout"},{"name":"broken","status":"failed","message":"I/O error"}]',
    ),
  ).toHaveLength(2);
  expect(parseChecks('{"checks":[]}')).toBeNull();
  expect(parseChecks('[{"name":"broken"')).toBeNull();
});

test("distinguishes diff hunk headers, file headers and added text", () => {
  expect(diffLineStyle("@@ -1,3 +1,4 @@")).toContain("accent");
  expect(diffLineStyle("+++ b/docs/release.md")).toContain("muted");
  expect(diffLineStyle("+++ This line starts with two plus signs")).toContain("bg-success-soft");
  expect(diffLineStyle("--- /dev/null")).toContain("muted");
  expect(diffLineStyle("-old text")).toContain("bg-destructive/10");
});
