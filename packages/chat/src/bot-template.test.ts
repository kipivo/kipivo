import { botTemplate, exportBotTemplate } from "@kipivo/protocol";
import { expect, test } from "bun:test";

test("exported Bot templates use a versioned allowlist and redact known credentials", () => {
  const raw = {
    name: "Reviewer",
    rolePrompt: "Review.\nBearer confidential-key-fixture",
    runtimeMode: "runner_executor",
    defaultExecutor: "mock",
    approvalMode: "ask",
    skills: ["Threat modeling"],
    preferredRunnerId: "runner-private",
    defaultProjectId: "project-private",
    encryptedHeaders: "ciphertext",
    memories: [{ content: "private memory" }],
  } as const;
  const exported = exportBotTemplate({ ...raw, skills: [...raw.skills] });
  expect(exported).toEqual({
    schemaVersion: 1,
    name: "Reviewer",
    rolePrompt: "Review.\n[REDACTED]",
    runtimeMode: "runner_executor",
    defaultExecutor: "mock",
    approvalMode: "ask",
    skills: ["Threat modeling"],
  });
  expect(botTemplate.safeParse(exported).success).toBe(true);
  expect(botTemplate.safeParse({ ...exported, schemaVersion: 2 }).success).toBe(false);
  expect(botTemplate.safeParse({ ...exported, runnerToken: "secret" }).success).toBe(false);
  expect(botTemplate.safeParse({ ...exported, rolePrompt: "" }).success).toBe(false);
});
