import { describe, expect, test } from "vitest";
import intents from "./conversation-intent.json";
import {
  conversationAddress,
  pasteConversationID,
  modelIntentTask,
  setConversationMode,
  suggestConversationMode,
} from "../conversation-address";

const id = "conv_550e8400-e29b-41d4-a716-446655440000";
const other = "conv_550e8400-e29b-41d4-a716-446655440001";

describe("pasted conversation IDs", () => {
  test("recognizes full leading IDs without scanning the task body", () => {
    expect(conversationAddress(id)).toMatchObject({ id, mode: null, task: "" });
    expect(conversationAddress("@资料员 #" + id + " 任务")).toMatchObject({
      id,
      mode: "#",
      task: "任务",
    });
    for (const text of [
      "说明 " + id,
      "ref@example.test " + id,
      "conv_550e",
      "@资料员 问题 #" + id,
      "\u0060" + id + "\u0060",
      id + "abc",
    ])
      expect(conversationAddress(text)).toBeNull();
  });
  test("inserting a single ID keeps task text, other addresses and explicit prefixes", () => {
    expect(pasteConversationID("总结", 2, 2, " " + id + "\n")).toBe(id + " 总结");
    expect(pasteConversationID("@资料员 #", 6, 6, id)).toBe("@资料员 #" + id + " ");
    expect(pasteConversationID("old hello", 0, 3, "@" + id)).toBe("@" + id + " hello");
    expect(pasteConversationID("", 0, 0, "mention " + id)).toBeNull();
    expect(pasteConversationID("", 0, 0, id + "\ncopy this")).toBeNull();
  });
  test("switching and removing only affect the selected address", () => {
    const draft = "@资料员 " + id + " 复核\n这一段";
    const target = conversationAddress(draft)!;
    const quoted = setConversationMode(draft, target, "#");
    expect(quoted).toBe("@资料员 #" + id + " 复核\n这一段");
    expect(setConversationMode(quoted, conversationAddress(quoted)!, "@")).toBe(
      "@资料员 @" + id + " 复核\n这一段",
    );
    expect(setConversationMode(quoted, conversationAddress(quoted)!, null)).toBe(
      "@资料员 复核\n这一段",
    );
    expect(conversationAddress(id + " #" + other + " 问题")).toMatchObject({
      id,
      mode: null,
      hasOtherQuote: true,
    });
  });
  test.each(intents)("suggests the reviewed intent for $task", ({ task, mode }) => {
    const selection = conversationAddress(id + " " + task)!;
    expect(selection.mode).toBeNull();
    expect(suggestConversationMode(selection.task)).toBe(mode);
  });

  test.each(intents)(
    "requests fallback only for unrecognized wording: $task",
    ({ task, fallback }) => {
      expect(modelIntentTask(conversationAddress(id + " " + task)!)).toBe(fallback ? task : null);
    },
  );

  test("explicit, empty, oversized or nested addresses stay local", () => {
    for (const draft of [
      id,
      "@" + id + " help",
      "#" + id + " help",
      id + " #" + other + " help",
      id + " help " + other,
      id + " " + "字".repeat(513),
    ]) {
      expect(modelIntentTask(conversationAddress(draft)!)).toBeNull();
    }
    expect(modelIntentTask(conversationAddress("@资料员 " + id + "   提炼重点  ")!)).toBe(
      "提炼重点",
    );
  });

  test("only clear non-conflicting wording suggests an action", () => {
    expect(suggestConversationMode("帮我总结会议")).toBe("#");
    expect(suggestConversationMode("向对方追问进展")).toBe("@");
    for (const task of ["", "你好", "不要发给他", "总结后转发"])
      expect(suggestConversationMode(task)).toBeNull();
  });
});
