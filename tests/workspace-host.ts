import type { Page } from "@playwright/test";

// An in-memory host exposes observable outcomes only. The storage mock sees synthetic data.
export async function workspaceHost(page: Page, separateSettings = false) {
  await page.addInitScript((separateSettings) => {
    type Channel = { id: number; onmessage: (frame: object) => void };
    let count = 0;
    let folder: string | null = null;
    let known = false;
    const versions = new Map<string, number>();
    let cancel: (() => void) | undefined;
    let done: (() => void) | undefined;
    let runs = 0;
    let approvals = 0;
    let active = false;
    let pi: Channel | undefined;
    let piModel = { provider: "", id: "" };
    let thinkingLevel = "medium";
    let closePi: (error: string) => void;
    const output = (channel: Channel, data: object) =>
      channel.onmessage({ type: "stdout", line: JSON.stringify(data) });
    const sample = "--- a/src/example.ts\n+++ b/src/example.ts\n@@ -1 +1 @@\n-before\n+after\n";
    const progress: string[] = [];
    const emit = (value: string) => {
      progress.push(value);
      document.documentElement.dataset.runs = progress.join(",");
    };
    window.addEventListener("finish-reply", () => done?.());
    Object.assign(window, {
      isTauri: true,
      __TAURI_INTERNALS__: {
        transformCallback: () => ++count,
        async invoke(
          command: string,
          args: {
            owner: string;
            channel: string;
            migrate: boolean;
            values: Record<string, unknown>;
            selection: object | null;
            workspace: string | null;
            token: string;
            key: string;
            clearFolder: boolean;
            source: string;
            content: string | null;
            change: null | {
              projects?: string;
              threads: Array<{ id: string; content: string | null }>;
            };
            revision: string;
            patch: string;
            access: string;
            action: { type: string; patch: string; path: string };
            launch: {
              kind: string;
              access: string;
              prompt: string;
              resume: string | null;
              model?: { id: string };
            };
            events: Channel;
            line: string;
          },
        ) {
          if (command === "open_settings") {
            if (!separateSettings) return false;
            document.documentElement.dataset.settings = args.channel;
            return true;
          }
          if (command === "device_preferences") {
            const prefs = JSON.parse(
              sessionStorage.devicePrefs ?? '{"locale":null,"theme":null,"favorites":null}',
            );
            for (const [key, value] of Object.entries(args.values)) {
              if (value != null && (!args.migrate || prefs[key] == null)) prefs[key] = value;
            }
            sessionStorage.devicePrefs = JSON.stringify(prefs);
            return prefs;
          }
          if (command === "model_preference") {
            const key = "model:" + args.owner;
            if (args.selection) sessionStorage.setItem(key, JSON.stringify(args.selection));
            return { selection: JSON.parse(sessionStorage.getItem(key) ?? "null") };
          }
          if (command === "load_token") return sessionStorage.getItem("mockViewer");
          if (command === "delete_token") {
            if (args.token !== sessionStorage.getItem("mockViewer")) return false;
            sessionStorage.removeItem("mockViewer");
            return true;
          }
          if (command === "load_library" || command === "save_library") {
            const key = args.owner === "guest" ? "mockLibrary" : "mockLibrary:" + args.owner;
            const version = versions.get(key) ?? 0;
            if (command === "load_library") {
              const content = sessionStorage.getItem(key);
              if (sessionStorage.holdHistory === "next") sessionStorage.holdHistory = key;
              if (sessionStorage.holdHistory === key) {
                document.documentElement.dataset.waitingHistory = "true";
                await new Promise<void>((resolve) =>
                  window.addEventListener("release-history", () => resolve(), { once: true }),
                );
                sessionStorage.removeItem("holdHistory");
                delete document.documentElement.dataset.waitingHistory;
              }
              return { revision: String(version), content, skipped: 0 };
            }
            if (sessionStorage.holdWrite === "next") {
              sessionStorage.removeItem("holdWrite");
              await new Promise<void>((resolve) =>
                window.addEventListener("release-write", () => resolve(), { once: true }),
              );
            }
            if (args.revision !== String(versions.get(key) ?? 0)) throw "CHAT_BUSY";
            if (args.change === null) sessionStorage.removeItem(key);
            else {
              const library = JSON.parse(
                sessionStorage.getItem(key) ?? '{"version":1,"threads":[],"projects":[]}',
              ) as {
                version: number;
                threads: Array<{ id: string }>;
                projects: unknown[];
              };
              if (args.change.projects !== undefined)
                library.projects = JSON.parse(args.change.projects) as unknown[];
              for (const item of args.change.threads) {
                const index = library.threads.findIndex((thread) => thread.id === item.id);
                if (item.content === null) {
                  if (index >= 0) library.threads.splice(index, 1);
                } else {
                  const thread = JSON.parse(item.content) as { id: string };
                  if (index >= 0) library.threads[index] = thread;
                  else library.threads.push(thread);
                }
              }
              sessionStorage.setItem(key, JSON.stringify(library));
            }
            versions.set(key, version + 1);
            return String(version + 1);
          }
          const background = (window as Window & { taskHost?: (args: object) => Promise<string> })
            .taskHost;
          if (command === "background_tasks")
            return background ? background(args) : JSON.stringify({ type: "offline" });
          if (command === "provider_settings")
            return background
              ? [
                  {
                    id: "4a8d9559-71be-4c68-9141-53e0150ed7e6",
                    name: "Local",
                    model: "sample",
                    baseUrl: "http://127.0.0.1:1/v1",
                    contextWindow: 32768,
                    hasKey: false,
                  },
                ]
              : [];
          if (command === "model_catalog") {
            if (args.source === "pi") {
              const base = {
                provider: "google-ai-ultra",
                rank: null,
                images: true,
                reasoning: true,
              };
              const thinking = { off: false, minimal: false };
              return {
                pi: [
                  { ...base, provider: "local", id: "vision-one", reasoning: false, thinking: {} },
                  { ...base, id: "gemini-4-carbon", thinking },
                  {
                    ...base,
                    id: "gemini-4-neon",
                    thinking: { ...thinking, xhigh: !sessionStorage.limitNeon },
                  },
                ],
              };
            }
            return {
              models: ["Alpha", "Beta", "Gamma"].map((name, i) => ({
                slug: name.toLowerCase(),
                display_name: name,
                priority: i,
                visibility: "list",
                default_reasoning_level: null,
                supported_reasoning_levels: [],
                additional_speed_tiers: [],
              })),
            };
          }
          if (command === "new_chat") {
            if (args.workspace) {
              cancel?.();
              known = false;
              if (pi) {
                pi = undefined;
                closePi("STOPPED");
              }
            }
            if (active) throw "CHAT_BUSY";
            if (args.clearFolder) folder = null;
            return folder;
          }
          if (command === "choose_folder") {
            if (active) throw "CHAT_BUSY";
            known = true;
            folder = document.documentElement.dataset.other ? "different" : "example";
            return folder;
          }
          if (command === "selected_project") return folder ? folder + "-id" : null;
          if (command === "reopen_project") {
            if (!known || args.key !== "example-id") throw "FOLDER_OPEN_FAILED";
            return (folder = "example");
          }
          if (command === "request_chat_access") return true;
          if (command === "inspect_project") {
            if (!folder || args.key !== folder + "-id") throw "FOLDER_OPEN_FAILED";
            switch (args.action.type) {
              case "files":
                return {
                  type: "files",
                  paths: ["src/example.ts", "tests/example.test.ts"],
                  truncated: false,
                };
              case "changes":
                return {
                  type: "changes",
                  branch: "canary",
                  files: [{ path: "src/example.ts", status: "modified", added: 2, removed: 1 }],
                  truncated: false,
                };
              case "diff":
                return {
                  type: "diff",
                  text: sample,
                  before: "before\n",
                  after: "after\n",
                  truncated: false,
                };
              case "preview":
                if (!args.action.patch.startsWith("--- a/src/example.ts")) throw "ACCESS_REQUIRED";
                return {
                  type: "preview",
                  path: "src/example.ts",
                  text: args.action.patch,
                  revision: args.action.patch.includes("+revised") ? "r2" : "r1",
                };
            }
          }
          if (command === "approve_patch") {
            if (args.revision !== "r2" || !args.patch.includes("+revised")) throw "ACCESS_REQUIRED";
            if (++approvals === 1) return false;
            if (approvals === 2) throw "ACCESS_REQUIRED";
            return true;
          }
          if (command === "stop_reply") {
            if (pi) {
              pi = undefined;
              closePi("STOPPED");
              return true;
            }
            if (!cancel) return false;
            cancel();
            return true;
          }
          if (command === "write_agent" && pi) {
            const request = JSON.parse(args.line);
            const { id, type } = request;
            if (type === "set_model") piModel = { provider: request.provider, id: request.modelId };
            if (type === "set_thinking_level") thinkingLevel = request.level;
            const data = type === "get_state" ? { model: piModel, thinkingLevel } : undefined;
            output(pi, { type: "response", command: type, id, success: true, data });
            if (type === "prompt") {
              const ok =
                request.images?.[0]?.mimeType === "image/jpeg" &&
                request.images[0].data.length > 10;
              const text =
                piModel.provider === "google-ai-ultra"
                  ? [piModel.id, thinkingLevel].join(" ")
                  : ok
                    ? "Image received"
                    : "No image";
              output(pi, {
                type: "message_end",
                message: {
                  role: "assistant",
                  stopReason: "stop",
                  content: [{ type: "text", text }],
                },
              });
              output(pi, { type: "agent_settled", aborted: false });
            }
            return null;
          }
          if (command !== "start_agent" || active) throw "CHAT_UNAVAILABLE";
          if (args.launch.kind === "pi") {
            pi = args.events;
            pi.onmessage({ type: "ready", cwd: "/example" });
            return new Promise((_, reject) => {
              closePi = reject;
            });
          }
          const { prompt, resume, model, access } = args.launch;
          if (
            prompt.endsWith("Second account") &&
            (resume || prompt.includes("First account") || folder || access !== "readOnly")
          )
            throw "CHAT_UNAVAILABLE";
          const serial = ++runs;
          const thread = args.events;
          let frames = 0;
          function send(item: object) {
            frames++;
            output(thread, item);
          }
          send({ type: "thread.started", thread_id: "aa-11" });
          for (const [i, command] of ["cat file", "rg text", "pnpm test"].entries()) {
            const item = { type: "command_execution", id: "step-" + i, command };
            send({ type: "item.started", item });
            send({
              type: "item.completed",
              item: {
                ...item,
                exit_code: i === 2 && prompt.endsWith("Fail a check") ? 1 : 0,
                aggregated_output: "excluded-output",
              },
            });
          }
          emit((model?.id ?? "default") + "-" + access);
          active = true;
          return new Promise((resolve, reject) => {
            function clear() {
              active = false;
              done = undefined;
              cancel = undefined;
            }
            cancel = () => {
              clear();
              reject("STOPPED");
            };
            done = () => {
              let text = "Reply " + serial;
              if (prompt.endsWith("Give me a patch") && prompt.includes("Propose edits"))
                text = "Proposed edit\n\n\x60\x60\x60diff\n" + sample + "\x60\x60\x60";
              if (
                prompt.endsWith("Check context") &&
                prompt.includes("shared goal") &&
                prompt.includes("src/example.ts") &&
                prompt.includes("file-content") &&
                prompt.includes("Reply 1")
              )
                text = "Context received";
              if (
                prompt.endsWith("Continue work") &&
                prompt.includes("First goal") &&
                prompt.includes("Reply 1") &&
                !prompt.includes("file-content") &&
                !resume &&
                access === "readOnly" &&
                folder === "example"
              )
                text = "Restored correctly";
              if (prompt.includes("Implement the requested") && prompt.includes("blue button"))
                text = "Implementation handed off";
              if (
                !resume &&
                prompt.includes("Implementation handed off") &&
                prompt.includes("Review the previous") &&
                prompt.includes("blue button")
              )
                text = "Review handed off";
              if (
                !resume &&
                prompt.includes("Review handed off") &&
                prompt.includes("Verify the outcome") &&
                prompt.includes("blue button")
              )
                text = "Verification handed off";
              send({ type: "item.completed", item: { type: "agent_message", text } });
              send({ type: "turn.completed" });
              clear();
              resolve(frames);
            };
            if (!prompt.endsWith("Hold")) done();
          });
        },
      },
    });
  }, separateSettings);
  await page.goto("/");
}
