import { expect, test } from "bun:test";
import { localRunnerChoices, preferredRunnerForDraft } from "./create-runner";

const runner = (
  id: string,
  online: boolean,
  kind: "local" | "sandbox" = "local",
  tokenPrefix: string | null = "active",
) => ({
  id,
  online,
  kind,
  tokenPrefix,
});

test("Bot creation suggests only a sole online eligible local runner", () => {
  const offline = runner("offline", false);
  const online = runner("online", true);
  const choices = localRunnerChoices([
    offline,
    online,
    runner("sandbox", true, "sandbox"),
    runner("revoked", true, "local", null),
  ]);
  expect(choices).toEqual([offline, online]);
  expect(preferredRunnerForDraft(choices)).toBe(online.id);
  expect(preferredRunnerForDraft([offline])).toBeNull();
  expect(preferredRunnerForDraft([online, runner("another", true)])).toBeNull();
  expect(preferredRunnerForDraft(choices, offline.id)).toBe(offline.id);
  expect(preferredRunnerForDraft(choices, null)).toBeNull();
});
