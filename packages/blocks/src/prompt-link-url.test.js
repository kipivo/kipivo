import { expect, test } from "bun:test";
import { directPromptLink, shortPromptLink } from "./prompt-link-url";

const base = "https://next.kipivo.com/dispatch";
const project = "01942f01-0000-7000-8000-000000000001";

test("direct link accounts for the exact URLSearchParams bytes and the console path", () => {
  const empty =
    base.replace("/dispatch", "/console/dispatch") +
    "?" +
    new URLSearchParams({ project, text: "" });
  const room = 8192 - new TextEncoder().encode(empty).length;
  expect(directPromptLink(base, { project, text: "a".repeat(room) })).toBeDefined();
  expect(directPromptLink(base, { project, text: "a".repeat(room + 1) })).toBeUndefined();
  const chinese = "测".repeat(Math.floor(room / 9));
  expect(directPromptLink(base, { project, text: chinese })).toBeDefined();
  expect(directPromptLink(base, { project, text: chinese + "测" })).toBeUndefined();
});

test("Desktop keeps short native links and falls back to HTTPS references", () => {
  expect(directPromptLink("kipivo://prompt", { project, text: "a b" })).toBe(
    `kipivo://prompt?project=${project}&text=a+b`,
  );
  expect(
    directPromptLink("kipivo://prompt", { project, text: "测".repeat(32_000) }),
  ).toBeUndefined();
  expect(shortPromptLink("http://localhost:4173", "fixture")).toBe(
    "https://localhost:4173/dispatch?ref=fixture",
  );
});
