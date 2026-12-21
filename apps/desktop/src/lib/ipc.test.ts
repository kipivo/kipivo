import assert from "node:assert/strict";
import type { AgentEvent } from "@kipivo/client/agent";
import { locales } from "@kipivo/i18n";
import { desktopErrorCode, desktopErrorKey, i18n } from "@kipivo/i18n/desktop";
import { test, vi } from "vitest";
import ipc from "../../contracts/ipc.json" with { type: "json" };

test("generated chat and credential commands are separate", async () => {
  const account = await import("./account.bindings.gen.ts");
  const chat = await import("./chat.bindings.gen.ts");
  assert.deepEqual(Object.keys(account.commands).sort(), [
    "confirmTokenSave",
    "deleteToken",
    "loadToken",
    "saveToken",
  ]);
  assert.deepEqual(Object.keys(chat.commands).sort(), [
    "chooseFolder",
    "newChat",
    "sendMessage",
    "stopReply",
  ]);
});

test("the bridge covers every public agent event", () => {
  const events = {
    working: { type: "working" },
    message: { type: "message", text: "Hello" },
  } satisfies { [E in AgentEvent as E["type"]]: E };
  assert.deepEqual(ipc.events, events);
});

test("every public IPC error has a distinct code and a message in each desktop locale", () => {
  const codes = Object.values(ipc.errors).flat();
  assert.equal(new Set(codes).size, codes.length);
  for (const locale of locales) {
    const t = i18n.createTranslator(locale, "app", {});
    for (const code of codes) {
      assert.equal(desktopErrorCode(code), code);
      const key = desktopErrorKey(code);
      const message = t(key);
      assert.notEqual(message, key);
      assert.ok(message.trim(), `${locale} needs a translation for ${code}`);
    }
  }
});

test("desktop adapters invoke the registered commands with the shared wire arguments", async () => {
  const calls: Array<{ name: string; args: unknown }> = [];
  // Exercise Tauri's own invoke and Channel serialization against a synthetic host.
  const host = {
    transformCallback: () => 42,
    async invoke(name: keyof typeof ipc.commands, args: unknown) {
      calls.push({ name, args: JSON.parse(JSON.stringify(args)) });
      const example = ipc.commands[name];
      if ("error" in example) throw example.error;
      return example.ok;
    },
  };
  vi.stubGlobal("isTauri", true);
  vi.stubGlobal("window", { __TAURI_INTERNALS__: host });
  const { credentials } = await import("./account/storage.ts");
  const { agent } = await import("./agent.ts");
  assert.ok(agent);
  const { chooseFolder, newChat, sendMessage, stopReply } = agent;
  const commands = {
    load_token: credentials.load,
    save_token: () => credentials.save("example"),
    confirm_token_save: () => credentials.confirm(1),
    delete_token: () => credentials.delete("example"),
    new_chat: () => newChat(false),
    choose_folder: chooseFolder,
    send_message: () => {
      const turn = sendMessage("", () => {});
      assert.equal(turn.channelId, 42);
      return turn.finished;
    },
    stop_reply: () => stopReply(42),
  } satisfies Record<keyof typeof ipc.commands, () => Promise<unknown>>;
  for (const name of Object.keys(commands) as Array<keyof typeof commands>) {
    const example = ipc.commands[name];
    const response = commands[name]();
    if ("error" in example) {
      await assert.rejects(response, (reason: unknown) => reason === example.error);
    } else {
      assert.deepEqual(await response, example.ok);
    }
    assert.deepEqual(calls.splice(0), [{ name, args: example.args }]);
  }
  await stopReply(null);
  await newChat(true);
  assert.deepEqual(calls, [
    { name: "stop_reply", args: { channelId: null } },
    { name: "new_chat", args: { clearFolder: true } },
  ]);
});
