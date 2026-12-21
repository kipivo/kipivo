import { stripVTControlCharacters } from "node:util";

declare const __KIPIVO_CLI_RELEASE__: boolean;
export const defaultProfile =
  typeof __KIPIVO_CLI_RELEASE__ !== "undefined" && __KIPIVO_CLI_RELEASE__ ? "prod" : "dev";

export class UsageError extends Error {}

// Treat provider output, saved names and paths as data even in an interactive terminal.
export function printable(value: string) {
  return stripVTControlCharacters(value).replace(/\p{Cc}/gu, (char) =>
    char === "\n" || char === "\t" ? char : "",
  );
}

export function label(value: string) {
  return printable(value).replace(/\s+/g, " ").trim();
}

export async function readInput(limit: number) {
  let text = "";
  for await (const chunk of process.stdin.setEncoding("utf8")) {
    text += chunk;
    if (text.length > limit * 2 + 2) throw new UsageError("Input is too long.");
  }
  text = text.trim();
  if (!text || [...text].length > limit)
    throw new UsageError("Expected 1 to " + limit + " characters on stdin.");
  return text;
}
