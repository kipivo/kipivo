import assert from "node:assert/strict";
import { locales } from "@kipivo/i18n";
import { desktopErrorCode, desktopErrorKey, i18n } from "@kipivo/i18n/desktop";
import { test, vi } from "vitest";
import ipc from "../../contracts/ipc.json" with { type: "json" };
import type {
  ChatAccess,
  DialogLocale,
  Frame,
  Inspect,
  Launch,
  TaskAction_Serialize,
} from "./chat.bindings.gen.js";

test("a retired provider cannot dispatch a late reset, launch or permission change", async () => {
  const { createTransport } = await import("./agent/transport.js");
  let active = true;
  const previous = createTransport(() => active);
  active = false;
  const stopped = (reason: unknown) => reason === "STOPPED";
  assert.throws(() => previous.reset(true), stopped);
  assert.throws(() => previous.requestAccess("workspaceWrite", "en"), stopped);
  assert.throws(() => previous.choose(), stopped);
  assert.throws(() => previous.stopPrevious(), stopped);
  assert.throws(() => previous.start({ kind: "kipivo", access: "readOnly" }, () => {}), stopped);
});

test("generated chat, settings window, terminal and credential commands are separate", async () => {
  const account = await import("./account.bindings.gen.js");
  const chat = await import("./chat.bindings.gen.js");
  const terminal = await import("./terminal.bindings.gen.js");
  const webview = await import("./webview.bindings.gen.js");
  assert.deepEqual(Object.keys(webview.commands).sort(), ["controlSettings", "openSettings"]);
  assert.deepEqual(Object.keys(terminal.commands).sort(), [
    "closeTerminal",
    "openTerminal",
    "readTerminal",
    "resizeTerminal",
    "writeTerminal",
  ]);
  assert.deepEqual(Object.keys(account.commands).sort(), [
    "confirmTokenSave",
    "deleteToken",
    "loadToken",
    "saveToken",
  ]);
  assert.deepEqual(Object.keys(chat.commands).sort(), [
    "approvePatch",
    "backgroundTasks",
    "chooseFolder",
    "devicePreferences",
    "inspectProject",
    "loadLibrary",
    "modelCatalog",
    "modelPreference",
    "newChat",
    "providerSettings",
    "reopenProject",
    "requestChatAccess",
    "saveLibrary",
    "selectedProject",
    "startAgent",
    "stopReply",
    "writeAgent",
  ]);
});

test("the bridge covers every launch and process frame", () => {
  const frames = {
    ready: { type: "ready", cwd: "/example" },
    stdout: { type: "stdout", line: "sample" },
  } satisfies { [E in Frame as E["type"]]: E };
  const inspections = {
    files: { type: "files" },
    changes: { type: "changes" },
    diff: { type: "diff", path: "sample.txt" },
    preview: { type: "preview", patch: "" },
  } satisfies { [E in Inspect as E["type"]]: E };
  assert.deepEqual(ipc.inspections, inspections);
  const id = "4a8d9559-71be-4c68-9141-53e0150ed7e6";
  const actions = {
    sync: { type: "sync", cursor: null },
    start: { type: "start" },
    stop: { type: "stop" },
    submit: {
      type: "submit",
      id,
      title: "Sample",
      project: "selected",
      provider: id,
      goal: "Example",
      dueAt: null,
    },
    get: { type: "get", id },
    cancel: { type: "cancel", id, attempt: 1 },
    retry: { type: "retry", id, attempt: 1 },
    remove: { type: "remove", id, attempt: 1 },
  } satisfies { [E in TaskAction_Serialize as E["type"]]: E };
  assert.deepEqual(ipc.taskActions, actions);
  const launches = {
    codex: { kind: "codex", prompt: "", resume: null, access: "readOnly", model: null },
    kipivo: { kind: "kipivo", access: "readOnly" },
    pi: { kind: "pi", access: "readOnly" },
    external: { kind: "external" },
  } satisfies { [E in Launch as E["kind"]]: E };
  assert.deepEqual(ipc.frames, frames);
  assert.deepEqual(ipc.launches, launches);
  const access = { readOnly: true, workspaceWrite: true, fullAccess: true } satisfies Record<
    ChatAccess,
    true
  >;
  assert.deepEqual(ipc.chatAccess, Object.keys(access));
  assert.deepEqual(ipc.dialogLocales, locales satisfies readonly DialogLocale[]);
});

test("every public IPC error has a distinct code and a message in each desktop locale", async () => {
  const { processError } = await import("./agent/transport.js");
  const codes = Object.values(ipc.errors).flat();
  assert.equal(new Set(codes).size, codes.length);
  for (const locale of locales) {
    const t = i18n.createTranslator(locale, "app", {});
    for (const raw of codes) {
      for (const profile of ["codex", "pi", "kipivo", "external"] as const) {
        const code = processError(profile, raw);
        assert.notEqual(code, "INTERRUPTED");
        if (raw.startsWith("PROCESS_"))
          assert.ok(code.startsWith(profile === "external" ? "ACP_" : `${profile.toUpperCase()}_`));
        else assert.equal(code, raw);
        assert.equal(desktopErrorCode(code), code);
        const key = desktopErrorKey(code);
        const message = t(key);
        assert.notEqual(message, key);
        assert.ok(message.trim(), `${locale} needs a translation for ${code}`);
      }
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
  const { credentials } = await import("./account/storage.js");
  const { controlSettings, openSettings } = await import("./agent/settings.js");
  const {
    backgroundClient,
    createTransport,
    devicePreferences,
    modelPreference,
    modelCatalog,
    providerSettings,
    workspace,
  } = await import("./agent/transport.js");
  const transport = createTransport(() => true);
  const { terminal } = await import("./terminal.js");
  let child: ReturnType<typeof transport.start>;
  const commands = {
    load_token: credentials.load,
    save_token: () => credentials.save("example"),
    confirm_token_save: () => credentials.confirm(1),
    delete_token: () => credentials.delete("example"),
    open_settings: () => openSettings("en", "0123456789abcdef0123456789abcdef"),
    control_settings: () => controlSettings(),
    device_preferences: () =>
      devicePreferences(true, { locale: "en", theme: null, favorites: null }),
    model_preference: () => modelPreference("guest", null),
    provider_settings: () => providerSettings({ type: "list" }),
    model_catalog: () => modelCatalog("codex"),
    new_chat: () => transport.reset(false),
    choose_folder: transport.choose,
    selected_project: workspace.selected,
    reopen_project: () => workspace.reopen("missing"),
    inspect_project: () => workspace.inspect("missing", { type: "files" }),
    approve_patch: () => workspace.approve("missing", { patch: "", revision: "" }, "en"),
    background_tasks: () => backgroundClient("guest").sync(),
    load_library: workspace.library("guest").load,
    save_library: () => workspace.library("guest").save("", null),
    request_chat_access: () => transport.requestAccess("readOnly", "en"),
    start_agent: () => {
      child = transport.start(
        { kind: "codex", prompt: "", resume: null, access: "readOnly", model: null },
        () => {},
      );
      return child.exited;
    },
    write_agent: () => child.write("sample"),
    stop_reply: () => child.stop(),
    open_terminal: () => terminal.open({ cols: 0, rows: 24 }),
    read_terminal: () => terminal.read(42),
    write_terminal: () => terminal.write(42, [3]),
    resize_terminal: () => terminal.resize(42, { cols: 80, rows: 24 }),
    close_terminal: () => terminal.close(42),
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
  await transport.stopPrevious();
  await transport.reset(true);
  await workspace.enter("guest");
  assert.deepEqual(calls, [
    { name: "stop_reply", args: { channelId: null } },
    { name: "new_chat", args: { clearFolder: true, workspace: null } },
    { name: "new_chat", args: { clearFolder: true, workspace: "guest" } },
  ]);
});
