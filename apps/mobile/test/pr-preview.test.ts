import { expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("previews only compatible platforms, builds only when requested and updates one PR comment", async () => {
  const dir = mkdtempSync(join(tmpdir(), "kipivo-preview-"));
  const bin = join(dir, "bin");
  mkdirSync(bin);
  function mock(name: string, script: string) {
    writeFileSync(join(bin, name), "#!/usr/bin/env bash\nset -eu\n" + script, { mode: 0o755 });
  }
  try {
    mock("bunx", 'echo \'{"runtimeVersion":"abc"}\'');
    mock(
      "eas",
      `
      echo "$*" >> "$RUNNER_TEMP/calls"
      case "$1" in
        build:list)
          if [[ "$*" == *"--platform ios"* && ! -f "$RUNNER_TEMP/built" ]]; then echo '[]'; else echo '[{"id":"expired","artifacts":{"buildUrl":"old"},"expirationDate":"2020-01-01T00:00:00Z"},{"id":"binary","artifacts":{"buildUrl":"available"}}]'; fi ;;
        build) touch "$RUNNER_TEMP/built" ;;
        update) echo '[{"group":"groupid","runtimeVersion":"abc"}]' ;;
        *) exit 1 ;;
      esac`,
    );
    mock(
      "gh",
      `
      case "$*" in
        *--paginate*) if [[ -f "$RUNNER_TEMP/posted" ]]; then echo '[{"id":42,"user":{"login":"github-actions[bot]"},"body":"<!-- kipivo-mobile-pr-preview -->"}]'; else echo '[]'; fi ;;
        *--jq*) echo "$CURRENT_SHA" ;;
        *POST*) touch "$RUNNER_TEMP/posted"; echo POST >> "$RUNNER_TEMP/methods" ;;
        *PATCH*) echo PATCH >> "$RUNNER_TEMP/methods" ;;
        *) exit 1 ;;
      esac`,
    );
    async function run(platform: string, current = "head") {
      const job = Bun.spawn(["bash", "scripts/pr-preview.sh"], {
        cwd: join(import.meta.dir, ".."),
        env: {
          ...process.env,
          PATH: bin + ":" + process.env.PATH,
          RUNNER_TEMP: dir,
          PR_SHA: "head",
          CURRENT_SHA: current,
          PR_NUMBER: "7",
          GITHUB_REPOSITORY: "test/app",
          GITHUB_SERVER_URL: "https://github.com",
          EXPO_PUBLIC_API_URL: "https://example.test",
          BUILD_PLATFORM: platform,
        },
        stderr: "pipe",
        stdout: "pipe",
      });
      expect(await job.exited).toBe(0);
    }
    await run("");
    const report = () => readFileSync(join(dir, "mobile-preview.md"), "utf8");
    expect(report()).toContain("/builds/binary");
    expect(report()).toContain("groupId=groupid&slug=kipivo");
    expect(report()).toContain("**ios** needs a test build");
    expect(readFileSync(join(dir, "calls"), "utf8")).not.toContain("build --platform");
    await run("ios");
    expect(report()).toContain("Open ios preview");
    expect(readFileSync(join(dir, "calls"), "utf8")).toContain(
      "build --platform ios --profile pr-preview",
    );
    await run("", "superseded");
    expect(readFileSync(join(dir, "methods"), "utf8")).toBe("POST\nPATCH\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
