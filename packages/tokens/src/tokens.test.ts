import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { palette } from "./index";

type Scheme = (typeof palette)["light"] | (typeof palette)["dark"];

function cssVarName(key: string) {
  return `--${key.replace(/([a-z])([A-Z0-9])/g, "$1-$2").toLowerCase()}`;
}

function renderVariables(scheme: Scheme, indent: string, includeRadius: boolean) {
  const lines: string[] = [];
  for (const [key, value] of Object.entries(scheme)) {
    lines.push(`${indent}${cssVarName(key)}: ${value};`);
    if (includeRadius && key === "ring") {
      lines.push(`${indent}--radius: 0.625rem;`);
    }
  }
  return lines.join("\n");
}

test("tokens.css matches the TypeScript palette across light, dark, and prefers-color-scheme", () => {
  const actual = readFileSync(new URL("./tokens.css", import.meta.url), "utf8").replaceAll(
    "\r\n",
    "\n",
  );
  const expected = `/* An explicit light scope also resets embedded previews within a dark host. */
:root,
[data-theme="light"] {
  color-scheme: light;
${renderVariables(palette.light, "  ", true)}
}

[data-theme="dark"] {
  color-scheme: dark;
${renderVariables(palette.dark, "  ", false)}
}

@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) {
    color-scheme: dark;
${renderVariables(palette.dark, "    ", false)}
  }
}

:root:not([data-theme-preference]) {
  color-scheme: light dark;
}
`;
  expect(actual).toBe(expected);
});
