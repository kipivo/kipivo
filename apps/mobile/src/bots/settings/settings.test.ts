import { expect, test } from "bun:test";
import {
  changedRoutineFields,
  makeRoutineDraft,
  parseRoutineDraft,
  type Routine,
} from "./routine-draft";
import { newMemory, visibleMemories } from "./scoped-memory";
import { linkCommand, linkStatus } from "./telegram-link";

const workspaceId = "0195448e-b596-7000-8000-000000000001";
const botId = "0195448e-b596-7000-8000-000000000002";
const routine: Routine = {
  id: "0195448e-b596-7000-8000-000000000003",
  workspaceId,
  botId,
  name: "Morning summary",
  prompt: "Summarize open reviews",
  cron: "0 9 * * 1-5",
  timezone: "Asia/Shanghai",
  mode: "alongside",
  enabled: true,
  onlyNotifyOnChange: false,
  endsAt: "2026-12-18T09:01:43.192Z",
  nextRunAt: null,
  lastRunAt: null,
};

test("routine edits preserve the existing schedule unless timing fields change", () => {
  const draft = makeRoutineDraft(routine, true);
  expect(draft.endsAt).toBe("2026-12-18 09:01");
  const parsed = parseRoutineDraft(
    { ...draft, prompt: "   Summarize approved reviews\n" },
    routine,
  );
  expect(parsed.error).toBeUndefined();
  const fields = parsed.fields!;
  expect(fields.endsAt).toBe(routine.endsAt);
  expect(changedRoutineFields(routine, fields)).toEqual({ prompt: "Summarize approved reviews" });
  expect(changedRoutineFields(routine, { ...fields, endsAt: null }).endsAt).toBeNull();
});

test("routine creation validates UTC dates and uses a paused draft when no project is set", () => {
  expect(makeRoutineDraft(null, false).enabled).toBe(false);
  const draft = { ...makeRoutineDraft(routine, true), enabled: false };
  const leap = parseRoutineDraft({ ...draft, endsAt: "2028-02-29 08:00" }, null);
  expect(leap.fields?.endsAt).toBe("2028-02-29T08:00:00.000Z");
  expect(parseRoutineDraft({ ...draft, endsAt: "2027-02-29 08:00" }, null)).toEqual({
    error: "endsAt",
  });
  expect(parseRoutineDraft({ ...draft, cron: "0 H * * *" }, null)).toEqual({ error: "cron" });
  expect(parseRoutineDraft({ ...draft, timezone: "Wrong/Timezone" }, null)).toEqual({
    error: "timezone",
  });
});

test("memory panes exclude mismatched scope, Bot, or workspace and create records in the selected scope", () => {
  const base = { content: "Note", sourceMessageId: null, createdAt: "2026-11-29T00:00:00.000Z" };
  const privateMemory = { ...base, id: "private", workspaceId, botId, scope: "bot" as const };
  const sharedMemory = {
    ...base,
    id: "shared",
    workspaceId,
    botId: null,
    scope: "workspace" as const,
  };
  const rows = [
    privateMemory,
    sharedMemory,
    { ...sharedMemory, workspaceId: "another-space" },
    { ...privateMemory, botId: "another-bot" },
  ];
  const privateScope = { workspaceId, botId, scope: "bot" as const };
  const sharedScope = { workspaceId, botId, scope: "workspace" as const };
  expect(visibleMemories(rows, privateScope)).toEqual([privateMemory]);
  expect(visibleMemories(rows, sharedScope)).toEqual([sharedMemory]);
  expect(newMemory(privateScope, "   private reminder   ")).toEqual({
    workspaceId,
    botId,
    scope: "bot",
    content: "private reminder",
  });
  expect(newMemory(sharedScope, "shared reminder")).toEqual({
    workspaceId,
    botId: null,
    scope: "workspace",
    content: "shared reminder",
  });
});

test("Telegram code flow waits with existing bindings, expires on time, and detects a newly linked chat", () => {
  const link = {
    code: "mock-code",
    expiresAt: "2026-11-29T00:05:00.000Z",
    previousIds: ["existing"],
  };
  const expiry = Date.parse(link.expiresAt);
  const existing = { id: "existing" };
  expect(linkCommand(link.code)).toBe("/kipivo_link mock-code");
  expect(linkStatus(link, [existing], expiry - 1)).toBe("waiting");
  expect(linkStatus(link, [existing], expiry)).toBe("expired");
  expect(linkStatus(link, [], expiry - 1)).toBe("waiting");
  expect(linkStatus(link, [existing, { id: "new" }], expiry - 1)).toBe("linked");
});
