import { describe, expect, test } from "vitest";
import { lintCommitMessages, parseCommitlintArgs } from "./commitlint";

describe("parseCommitlintArgs", () => {
  test("parses --edit and --from/--to flags", () => {
    expect(parseCommitlintArgs(["--edit", ".git/COMMIT_EDITMSG"])).toEqual({
      edit: ".git/COMMIT_EDITMSG",
      from: undefined,
      to: undefined,
    });
    expect(parseCommitlintArgs(["--from", "abc123", "--to", "def456"])).toEqual({
      edit: undefined,
      from: "abc123",
      to: "def456",
    });
  });

  test("rejects unknown flags", () => {
    expect(() => parseCommitlintArgs(["--unknown"])).toThrow();
  });
});

describe("lintCommitMessages", () => {
  test("accepts conventional commits matching repository config", async () => {
    const validMessages = [
      "feat(desktop): add MyGo window shortcuts",
      "fix(auth): harden CSRF checks with TypeScript",
      "refactor(desktop)!: use com.kipivo.desktop for storage",
      "chore(deps): upgrade dependencies\n\nKeep lockfile in sync.",
    ];
    const result = await lintCommitMessages(validMessages);
    expect(result.valid).toBe(true);
  });

  test("rejects non-kebab scopes, overlong headers, and missing body blank lines", async () => {
    const badScope = await lintCommitMessages(["feat(DesktopUI): add panel"]);
    expect(badScope.valid).toBe(false);
    expect(badScope.results[0]?.errors.some((e) => e.name === "scope-case")).toBe(true);

    const longHeader = await lintCommitMessages(["feat(desktop): " + "a".repeat(100)]);
    expect(longHeader.valid).toBe(false);
    expect(longHeader.results[0]?.errors.some((e) => e.name === "header-max-length")).toBe(true);

    const noBlankLine = await lintCommitMessages([
      "fix(api): check origin\nbody without blank line",
    ]);
    expect(noBlankLine.valid).toBe(false);
    expect(noBlankLine.results[0]?.errors.some((e) => e.name === "body-leading-blank")).toBe(true);
  });

  test("rejects AI Co-Authored-By trailers while allowing human co-authors", async () => {
    const aiTrailer = await lintCommitMessages([
      "feat(desktop): add tray menu\n\nCo-Authored-By: Claude <noreply@anthropic.com>",
    ]);
    expect(aiTrailer.valid).toBe(false);
    expect(aiTrailer.results[0]?.errors.some((e) => e.name === "no-ai-co-author")).toBe(true);

    const humanTrailer = await lintCommitMessages([
      "feat(desktop): add tray menu\n\nCo-Authored-By: Alice <alice@example.com>",
    ]);
    expect(humanTrailer.valid).toBe(true);
  });
});
