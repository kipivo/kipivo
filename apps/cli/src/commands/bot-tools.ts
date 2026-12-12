import type { CoreRpcClient } from "@kipivo/client";
import { BotAutomationInputSchema } from "@kipivo/protocol/domain";
import { botSchedule } from "./bot-plans.js";

export async function runBotTools(
  client: CoreRpcClient,
  scope: { workspaceId: string; botId: string },
  args: readonly string[],
  projects: string[],
  target: () => string,
  flag: (name: string) => string | undefined,
  need: (name: string) => string,
  print: (value: unknown) => void,
) {
  const [tool, command = "list"] = args;
  function confirm() {
    if (!args.includes("--confirm")) throw new Error("Review the operation and pass --confirm");
  }
  if (tool === "knowledge") {
    const api = client.botKnowledge;
    if (command === "list") return print(await api.list(scope));
    if (command === "search")
      return print(
        await api.search({
          ...scope,
          query: need("query"),
          projectIds: projects.length ? projects : undefined,
        }),
      );
    if (command === "watch" || command === "unwatch") {
      confirm();
      return print(
        await api.autoRefresh({
          ...scope,
          projectId: target(),
          enabled: command === "watch",
          confirm: true,
        }),
      );
    }
    if (command === "build" || command === "clear") {
      confirm();
      return print(await api[command]({ ...scope, projectId: target(), confirm: true }));
    }
    throw new Error("Expected knowledge list, build, watch, unwatch, clear or search");
  }
  const api = client.botAutomations;
  if (command === "list")
    return print(
      (await api.list(scope)).map(
        ({
          id,
          name,
          status,
          reason,
          projectId,
          threadId,
          schedule,
          nextAt,
          attempts,
          maxRuns,
        }) => ({
          id,
          name,
          status,
          reason,
          projectId,
          threadId,
          schedule,
          nextAt,
          attempts,
          maxRuns,
        }),
      ),
    );
  if (command === "create") {
    const event = flag("on");
    const file = flag("file");
    if (
      event &&
      (["describe", "daily", "weekdays", "interval", "timezone"].some(
        (name) => flag(name) !== undefined,
      ) ||
        args.filter((a) => a === "--on").length !== 1)
    )
      throw new Error("Choose one --on event or a time schedule");
    if (file && event !== "file_changed") throw new Error("--file requires --on file_changed");
    if (event && !["git_commit", "file_changed", "check_failed"].includes(event))
      throw new Error("Choose --on git_commit, file_changed or check_failed");
    const draft = BotAutomationInputSchema.parse({
      ...scope,
      projectId: target(),
      threadId: need("thread"),
      name: need("name"),
      prompt: need("prompt"),
      schedule: event
        ? { kind: "event", event, ...(event === "file_changed" ? { path: need("file") } : {}) }
        : botSchedule(flag),
      maxRuns: Number(need("max-runs")),
      failureLimit: Number(need("failure-limit")),
    });
    return print(await api.create(draft));
  }
  const ref = { ...scope, id: need("id") };
  if (command === "get") return print(await api.get(ref));
  if (command === "history") return print(await api.history({ ...ref, before: flag("before") }));
  if (
    command === "enable" ||
    command === "remove" ||
    command === "pause" ||
    command === "refresh"
  ) {
    const current = await api.get(ref);
    let confirmDigest: string | undefined;
    if (command === "enable" || command === "remove") {
      confirm();
      confirmDigest = need("digest");
      if (confirmDigest !== current.digest)
        throw new Error("Review the latest version with bot automations get");
    }
    const result = await api.act({
      ...ref,
      version: current.version,
      action: command,
      confirmDigest,
    });
    return print({
      id: result.id,
      status: result.status,
      nextAt: result.nextAt,
      version: result.version,
    });
  }
  throw new Error("Unknown automation command");
}
