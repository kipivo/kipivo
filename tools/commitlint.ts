import { format, lint, load, read } from "@commitlint/core";
import { parseArgs } from "node:util";

export interface CommitlintCliOptions {
  edit?: string | boolean;
  from?: string;
  to?: string;
}

export function parseCommitlintArgs(argv: string[]): CommitlintCliOptions {
  const { values } = parseArgs({
    args: argv,
    strict: true,
    allowPositionals: false,
    options: {
      edit: { type: "string", short: "e" },
      from: { type: "string", short: "f" },
      to: { type: "string", short: "t" },
    },
  });
  return {
    edit: values.edit,
    from: values.from,
    to: values.to,
  };
}

const AI_CO_AUTHOR_PATTERN =
  /^co-authored-by:\s*.*(?:claude|codex|copilot|chatgpt|openai|anthropic|gemini|antigravity|cursor|windsurf|aider|devin|noreply@anthropic\.com|noreply@openai\.com)/im;

export function hasAiCoAuthor(message: string): boolean {
  return AI_CO_AUTHOR_PATTERN.test(message);
}

export async function lintCommitMessages(messages: string[], cwd = process.cwd()) {
  const config = await load({}, { cwd });
  const parserOpts = config.parserPreset?.parserOpts;
  const results = await Promise.all(
    messages.map(async (message) => {
      const outcome = await lint(message, config.rules, {
        ...(parserOpts
          ? { parserOpts: parserOpts as NonNullable<Parameters<typeof lint>[2]>["parserOpts"] }
          : {}),
        plugins: config.plugins,
        ignores: config.ignores,
        defaultIgnores: config.defaultIgnores,
      });
      if (hasAiCoAuthor(message)) {
        return {
          ...outcome,
          valid: false,
          errors: [
            ...outcome.errors,
            {
              level: 2 as const,
              valid: false,
              name: "no-ai-co-author",
              message:
                "AI tools cannot be listed in Co-Authored-By trailers; human contributors remain solely accountable",
            },
          ],
        };
      }
      return outcome;
    }),
  );
  const valid = results.every((result) => result.valid);
  const output = format({ results }, { helpUrl: config.helpUrl });
  return { valid, results, output };
}

async function readStdin(): Promise<string[]> {
  if (process.stdin.isTTY) return [];
  const text = await Bun.stdin.text();
  return text.trim() ? [text] : [];
}

if (import.meta.main) {
  const options = parseCommitlintArgs(process.argv.slice(2));
  const hasGitOptions = Boolean(options.edit || options.from || options.to);
  const messages = hasGitOptions
    ? await read({
        edit: options.edit,
        from: options.from,
        to: options.to,
        cwd: process.cwd(),
      })
    : await readStdin();

  if (messages.length === 0) {
    console.error("No commit messages found to lint.");
    process.exit(1);
  }

  const { valid, output } = await lintCommitMessages(messages);
  if (output) {
    console.log(output);
  }
  if (!valid) {
    process.exit(1);
  }
}
