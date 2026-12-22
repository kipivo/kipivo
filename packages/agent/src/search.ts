import type { AgentTool } from "@earendil-works/pi-agent-core";
import { bool, obj, opt, str } from "@earendil-works/pi-schema";
import type { NativeTools } from "./native-tools.js";

const args = obj({
  pattern: str({ minLength: 1, maxLength: 512, description: "Single-line search pattern" }),
  regex: opt(bool({ description: "Use a ripgrep regular expression instead of literal text" })),
  ignoreCase: opt(bool()),
});

export function searchTool(
  native: NativeTools,
  read: (path: string) => Promise<string>,
): AgentTool<typeof args> {
  return {
    name: "search",
    label: "Search project",
    description:
      "Search the project's UTF-8 files with ripgrep. Respects ignore files and skips private paths. Returns up to 40 matches as path:line:text. Defaults to case-sensitive literal text.",
    parameters: args,
    async execute(_id, { pattern, regex, ignoreCase }, signal) {
      const mode = (regex ? "regex" : "literal") + (ignoreCase ? "-i" : "");
      try {
        const result = await native.search(pattern, mode, signal);
        const matches: string[] = [];
        let current: string | undefined;
        let lines: string[] | undefined;
        let size = 0;
        let truncated = result.truncated;
        for (const record of result.text.split("\n")) {
          signal?.throwIfAborted();
          if (!record) continue;
          const entry = JSON.parse(record);
          if (entry.type !== "match") continue;
          const { path, line_number: n, lines: found } = entry.data;
          if (
            typeof path?.text !== "string" ||
            typeof found?.text !== "string" ||
            !Number.isSafeInteger(n) ||
            n < 1
          )
            continue;
          // Only return a match after the same checks as read, including hard
          // links, file size, path components, binary content and UTF-8 validity.
          const file = path.text.replace(/^\.[\\/]/, "");
          if (/[\r\n]/.test(file)) continue;
          if (current !== file) {
            current = file;
            const source = await read(file).catch(() => undefined);
            lines = source?.split("\n");
          }
          const line = lines?.[n - 1];
          if (line === undefined || line !== found.text.replace(/\n$/, "")) continue;
          const text = line.trimEnd();
          const match =
            file + ":" + n + ":" + (text.length > 400 ? text.slice(0, 399) + "…" : text);
          if (matches.length === 40 || size + match.length > 7900) {
            truncated = true;
            break;
          }
          matches.push(match);
          size += match.length + 1;
        }
        if (truncated) matches.push("[truncated; narrow the pattern]");
        return {
          content: [{ type: "text", text: matches.join("\n") || "No matches." }],
          details: undefined,
        };
      } catch {
        signal?.throwIfAborted();
        throw new Error(
          "Project search failed. Check the single-line pattern and try a narrower search.",
        );
      }
    },
  };
}
