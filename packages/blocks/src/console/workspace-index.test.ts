import { expect, test } from "bun:test";
import { defaultWorkspace } from "./workspace-index";

test("defaultWorkspace prefers the personal workspace and falls back to the first entry", () => {
  expect(defaultWorkspace()).toBeUndefined();
  expect(defaultWorkspace([])).toBeUndefined();
  expect(
    defaultWorkspace([
      { id: "team-1", isPersonal: false },
      { id: "personal-1", isPersonal: true },
    ]),
  ).toEqual({ id: "personal-1", isPersonal: true });
  expect(defaultWorkspace([{ id: "first" }, { id: "second" }])).toEqual({ id: "first" });
});
