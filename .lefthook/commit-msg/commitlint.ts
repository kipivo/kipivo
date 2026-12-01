import lint from "@commitlint/lint";

const messageFile = process.argv[2];
if (!messageFile) {
  console.error("Usage: bun run .lefthook/commit-msg/commitlint.ts <message-file>");
  process.exit(1);
}

const message = (await Bun.file(messageFile).text()).trimEnd();
const { valid, errors } = await lint(
  message,
  {
    "type-empty": [2, "never"],
    "type-enum": [
      2,
      "always",
      [
        "build",
        "chore",
        "ci",
        "docs",
        "feat",
        "fix",
        "perf",
        "refactor",
        "revert",
        "style",
        "test",
      ],
    ],
    "subject-empty": [2, "never"],
  },
  { parserOpts: { headerPattern: /^(\w+)(?:\(([^()]+)\))?!?: (.+)$/ } },
);

if (!valid || !message) {
  for (const error of errors) {
    console.error(`- ${error.message} [${error.name}]`);
  }
  console.error("Use a Conventional Commit message such as fix(api): handle expired sessions");
  process.exitCode = 1;
}
