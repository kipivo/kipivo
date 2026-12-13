import { runKnowledge } from "./bot-knowledge.js";
import { automationTemplate } from "@kipivo/client";
import type { CoreRpcClient } from "@kipivo/client";
import { BotAutomationInputSchema } from "@kipivo/protocol/domain";
import { botSchedule } from "./bot-plans.js";

import type { BotCommand, BotToolCommand } from "./bot-command.js";
export async function runBotTools(client: CoreRpcClient, ctx: BotCommand) {
  const { args } = ctx;
  const [tool, command = "list"] = args;
  function confirm() {
    if (!args.includes("--confirm")) throw new Error("Review the operation and pass --confirm");
  }

  const options = { ...ctx, command, confirm };
  if (tool === "knowledge") return runKnowledge(client.botKnowledge, options);
  if (tool === "mcp") {
    const { runBotMcp } = await import("./bot-mcp.js");
    return runBotMcp(client.botMcp, options);
  }
  return runAutomation(client, options);
}
async function runAutomation(client: CoreRpcClient, ctx: BotToolCommand) {
  const { scope, command, flag, required: need, print, confirm } = ctx;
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
  const instruction = flag("instruction");

  if (command === "preview" || instruction) return fromInstruction(client, ctx, instruction);
  if (command === "create") return createAutomation(client, ctx);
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

async function fromInstruction(
  client: CoreRpcClient,
  { args, scope, command, print, flag, required: need, target }: BotToolCommand,
  instruction?: string,
) {
  const api = client.botAutomations;
  if (
    (command !== "preview" && command !== "create") ||
    !instruction ||
    args.filter((a) => a === "--instruction").length !== 1 ||
    ["on", "file", "repo", "daily", "weekdays", "interval", "from-run", "prompt", "describe"].some(
      (arg) => flag(arg) !== undefined,
    )
  )
    throw new Error("Give a single --instruction with time and task");
  const parsed = automationTemplate(
    instruction,
    flag("timezone") ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
  );
  if (!parsed)
    throw new Error("Use one schedule followed by a task, e.g. 'every weekday at 9 am check CI'");
  const { schedule, prompt } = parsed;
  const preview = BotAutomationInputSchema.pick({
    name: true,
    prompt: true,
    schedule: true,
    maxRuns: true,
    failureLimit: true,
  }).parse({
    schedule,
    prompt,
    name: flag("name") ?? parsed.name,
    maxRuns: Number(flag("max-runs") ?? 3),
    failureLimit: Number(flag("failure-limit") ?? 1),
  });
  if (command === "preview")
    return print({ ...preview, ...(await client.botPlans.preview({ schedule })) });
  return print(
    await api.create(
      BotAutomationInputSchema.parse({
        ...preview,
        ...scope,
        threadId: need("thread"),
        projectId: target(),
      }),
    ),
  );
}

async function createAutomation(
  client: CoreRpcClient,
  { scope, args, flag, required: need, print, target }: BotToolCommand,
) {
  const api = client.botAutomations;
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
  const github = event?.startsWith("github_");
  if (flag("repo") && !github) throw new Error("--repo requires a GitHub event");
  if (
    event &&
    ![
      "git_commit",
      "file_changed",
      "check_failed",
      "github_issue",
      "github_pr",
      "github_ci_failed",
    ].includes(event)
  )
    throw new Error(
      "Choose --on git_commit, file_changed, check_failed, github_issue, github_pr or github_ci_failed",
    );
  const projectId = target();
  const runId = flag("from-run");
  if (runId && (flag("prompt") !== undefined || flag("thread") !== undefined))
    throw new Error("Use --from-run without --prompt or --thread");
  const source = runId
    ? await client.botLibrary.repeatDraft({ ...scope, projectId, runId })
    : undefined;
  const draft = BotAutomationInputSchema.parse({
    ...scope,
    projectId,
    threadId: source?.threadId ?? need("thread"),
    name: need("name"),
    prompt: source?.prompt ?? need("prompt"),
    schedule: event
      ? {
          kind: "event",
          event,
          ...(event === "file_changed" ? { path: need("file") } : {}),
          ...(github ? { repository: need("repo") } : {}),
        }
      : botSchedule(flag),
    maxRuns: Number(need("max-runs")),
    failureLimit: Number(need("failure-limit")),
  });
  const saved = await api.create(runId ? { ...draft, fromRunId: runId } : draft);
  if (source)
    return print({
      id: saved.id,
      status: saved.status,
      projectId: saved.projectId,
      threadId: saved.threadId,
    });
  return print(saved);
}
