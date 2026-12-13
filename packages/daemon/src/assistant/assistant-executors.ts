import { randomUUID } from "node:crypto";
import type { ProbeState } from "@kipivo/protocol/domain";
import fs from "node:fs";
import { redactSecrets } from "@kipivo/core";
import path from "node:path";
import type { BotService, HarnessAdapterPort, HarnessRunContext } from "@kipivo/core";
import type { AssistantStorageSlice } from "@kipivo/storage";
import {
  defineAssistantPlugin,
  type Bot,
  type ExecutorSpec,
  type AssistantPlugin,
} from "@kipivo/protocol/domain";
import { digest, ensure, owner } from "./assistant-memory.js";
import { shellEscape } from "../adapters/external-cli-harness.js";

type Target = { turnId: string; projectId: string };
type Run = Target & {
  executor: string;
  revision: string;
  resume: boolean;
  environment: Bot["environment"];
  prompt: string;
  confirm: true;
};
const builtin: ExecutorSpec[] = [
  {
    id: "codex",
    label: "Codex CLI",
    binary: "codex",
    args: ["exec", "--json"],
    resumeArgs: ["exec", "resume", "--json", "{session}"],
  },
  {
    id: "claude",
    label: "Claude Code",
    binary: "claude",
    args: ["--print", "--output-format", "json"],
    resumeArgs: ["--print", "--output-format", "json", "--resume", "{session}"],
  },
  {
    id: "opencode",
    label: "OpenCode",
    binary: "opencode",
    args: ["run", "--format", "json"],
    resumeArgs: ["run", "--format", "json", "--session", "{session}"],
  },
];
function plugins(dir: string): AssistantPlugin {
  const file = path.join(dir, "assistant-plugins.json");
  if (!fs.existsSync(file)) return { sources: [], executors: [] };
  try {
    ensure(fs.lstatSync(file).isFile() && fs.statSync(file).size <= 65536);
    const result = defineAssistantPlugin(JSON.parse(fs.readFileSync(file, "utf8")));
    const ids = ["pi", ...builtin.map((b) => b.id), ...result.executors.map((e) => e.id)];
    ensure(new Set(ids).size === ids.length);
    for (const spec of result.executors) {
      ensure(!spec.resumeArgs || spec.resumeArgs.includes("{session}"));
      ensure(
        [spec.label, ...spec.args, ...(spec.resumeArgs ?? [])].every(
          (arg) =>
            !arg.includes("\0") &&
            redactSecrets(arg) === arg &&
            !/(?:--(?:token|password|api[-_]key)|-----BEGIN)/i.test(arg),
        ),
      );
    }
    return result;
  } catch {
    // A broken optional manifest disables its registrations, never the built-in assistant.
    return { sources: [], executors: [] };
  }
}
function sessionFrom(output: string) {
  const response = JSON.parse(output);
  ensure(response.exitCode === 0 && typeof response.stdout === "string");
  for (const line of (response.stdout as string).slice(0, 65536).split("\n")) {
    let item;
    try {
      item = JSON.parse(line);
    } catch {
      continue;
    }
    const id = item?.thread_id ?? item?.session_id ?? item?.sessionID;
    if (typeof id === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{1,127}$/.test(id)) return id;
  }
}
const probePrompt = "Reply exactly KIPIVO_READY. Do not read files, use tools or make changes.";
function diagnosis(output: string): ProbeState {
  try {
    const { exitCode, stdout, stderr } = JSON.parse(output);
    if (exitCode === 127) return "missing";
    if (
      /unauthenticated|unauthorized|not logged in|invalid api key|login required|authentication required/i.test(
        String(stderr) + String(stdout),
      )
    )
      return "auth";
    if (exitCode !== 0) return "failed";
    for (const line of String(stdout).split("\n")) {
      if (line.trim() === "KIPIVO_READY") return "ready";
      try {
        const item = JSON.parse(line);
        if (
          [item?.result, item?.text, item?.item?.text, item?.part?.text].some(
            (value) => typeof value === "string" && value.trim() === "KIPIVO_READY",
          )
        )
          return "ready";
      } catch {
        continue;
      }
    }
    return "unverified";
  } catch {
    return "failed";
  }
}
function installed(binary: string) {
  return ["/usr/bin", "/bin", "/usr/local/bin", "/opt/homebrew/bin"].some((dir) => {
    try {
      const file = path.join(dir, binary);
      fs.accessSync(file, fs.constants.X_OK);
      return fs.statSync(file).isFile();
    } catch {
      return false;
    }
  });
}
export class AssistantExecutors {
  constructor(
    private db: Pick<AssistantStorageSlice, "assistant" | "bots" | "runs" | "runInTransaction">,
    private dir: string,
  ) {}
  get sources() {
    return [...new Set(["local", ...plugins(this.dir).sources])];
  }
  private catalog() {
    return [...builtin, ...plugins(this.dir).executors];
  }
  private binding(
    bot: Bot,
    { thread, project, spec }: { thread: string; project: string; spec: ExecutorSpec },
  ) {
    return digest(owner(bot), thread, project, bot.environment, spec);
  }
  list(bot: Bot, input: Target) {
    const turn = this.db.bots.find(bot, "id", input.turnId);
    ensure(
      turn &&
        !this.db.bots.archived(bot, turn.threadId) &&
        bot.folders.some((f) => f.id === input.projectId && f.access === "write"),
    );
    if (turn.initiatedBy) return [];
    return this.catalog().map((spec) => {
      const key = this.binding(bot, { thread: turn.threadId, project: input.projectId, spec });
      const session = this.db.assistant.get(bot, "session", key);
      return {
        id: spec.id,
        label: spec.label,
        binary: spec.binary,
        available: installed(spec.binary),
        probeRunId: this.db.assistant.get(
          bot,
          "probe",
          digest(input.projectId, bot.environment, spec),
        )?.runId,
        session: !!session,
        resumable: !!spec.resumeArgs,
        revision: digest(key, session?.session, input.turnId),
      };
    });
  }
  async execute(bot: Bot, input: Run, service: BotService) {
    const db = this.db,
      store = db.assistant;
    const turn = db.bots.find(bot, "id", input.turnId);
    ensure(turn && !turn.initiatedBy && bot.environment === input.environment && input.confirm);
    const execute = () =>
      service.execute({
        ...owner(bot),
        turnId: turn.id,
        environment: input.environment,
        projectId: input.projectId,
        prompt: input.prompt,
        confirm: true,
      });
    const prior = store.get(bot, "executor", turn.id);
    if (turn.runId) {
      ensure(
        prior?.spec.id === input.executor &&
          prior.revision === input.revision &&
          !!prior.session === input.resume,
      );
      return execute();
    }
    const spec = this.catalog().find((e) => e.id === input.executor);
    ensure(
      spec && this.list(bot, input).some((c) => c.id === spec.id && c.revision === input.revision),
    );
    const binding = this.binding(bot, { thread: turn.threadId, project: input.projectId, spec });
    const session = input.resume ? store.get(bot, "session", binding)?.session : undefined;
    ensure(!prior && (!input.resume || (session && spec.resumeArgs)));
    // Preserve only a routing marker on export. Losing a native session must
    // never cause recovery to run the original instructions with Pi.
    store.put(bot, { kind: "external", id: turn.id, body: { selected: true } });
    store.put(bot, {
      kind: "executor",
      id: turn.id,
      body: {
        binding,
        spec,
        revision: input.revision,
        session,
        projectId: input.projectId,
        environment: input.environment,
      },
    });
    try {
      return await execute();
    } catch (error) {
      if (!db.bots.find(bot, "id", turn.id)?.runId) {
        store.remove(bot, "executor", turn.id);
        store.remove(bot, "external", turn.id);
      }
      throw error;
    }
  }
  async probe(
    bot: Bot,
    input: Omit<Run, "prompt" | "resume"> & { requestId: string },
    service: BotService,
  ) {
    ensure(input.confirm && input.environment === bot.environment);
    const { projectId, requestId, revision, environment } = input;
    const existing = this.db.bots.find(bot, "request_id", requestId);
    if (existing) {
      const selection = this.db.assistant.get(bot, "executor", existing.id);
      ensure(
        selection?.probe &&
          selection.revision === revision &&
          selection.projectId === projectId &&
          selection.spec.id === input.executor &&
          existing.runId,
      );
      return { runId: existing.runId };
    }
    const spec = this.catalog().find((s) => s.id === input.executor);
    ensure(spec && this.list(bot, input).some((c) => c.id === spec.id && c.revision === revision));
    const threadId = randomUUID(),
      turnId = randomUUID();
    this.db.runInTransaction(() => {
      this.db.bots.append({
        ...owner(bot),
        requestId,
        id: turnId,
        threadId,
        projectIds: [projectId],
        initiatedBy: "job",
        question: "Check executor: " + spec.label,
        answer: "Sandbox readiness probe",
        references: [],
        runId: null,
        createdAt: new Date().toISOString(),
      });
      this.db.assistant.put(bot, {
        kind: "executor",
        id: turnId,
        body: {
          spec,
          projectId,
          environment,
          revision,
          probe: true,
          binding: this.binding(bot, { thread: threadId, project: projectId, spec }),
        },
      });
    });
    const result = await service.execute({
      ...owner(bot),
      turnId,
      environment,
      projectId,
      prompt: probePrompt,
      confirm: true,
    });
    if (this.db.assistant.get(bot, "executor", turnId)?.probe)
      this.db.assistant.put(bot, {
        kind: "probe",
        id: digest(projectId, environment, spec),
        body: {
          projectId,
          runId: result.runId,
        },
      });
    return result;
  }
  health(bot: Bot, id: string) {
    const turn = this.db.bots.find(bot, "run_id", id);
    const run = this.db.runs.get(id);
    const selection = turn && this.db.assistant.get(bot, "executor", turn.id);
    ensure(
      selection?.probe &&
        run?.workspaceId === bot.workspaceId &&
        bot.folders.some((f) => f.id === run.projectId),
    );
    return { status: run.status, result: selection.result };
  }
  wrap(base: HarnessAdapterPort): HarnessAdapterPort {
    return {
      name: base.name,
      steerRun: (...args) => base.steerRun?.(...args) ?? false,
      runSession: async (ctx: HarnessRunContext) => {
        const bot = this.db.bots.forWorkspace(ctx.run.workspaceId);
        const turn = bot && this.db.bots.find(bot, "run_id", ctx.run.id);
        if (!bot || !turn) return base.runSession(ctx);
        const store = this.db.assistant;
        const selection = store.get(bot, "executor", turn.id);
        if (!selection) {
          ensure(!store.get(bot, "external", turn.id));
          return base.runSession(ctx);
        }
        const { binding, session, spec, environment, projectId } = selection;
        ensure(
          projectId === ctx.run.projectId &&
            environment === ctx.run.environment &&
            this.catalog().some((s) => digest(s) === digest(spec)) &&
            binding === this.binding(bot, { thread: turn.threadId, project: projectId, spec }),
        );
        const args = session ? spec.resumeArgs : spec.args;
        ensure(args && (!session || store.get(bot, "session", binding)?.session === session));
        const command = [
          spec.binary,
          ...args.map((a) => (a === "{session}" && session ? session : a)),
          selection.probe ? probePrompt : "Task:\n" + ctx.task.prompt,
        ]
          .map(shellEscape)
          .join(" ");
        ctx.emitStreamChunk("tool.call", { adapter: spec.id, toolName: "bash", resume: !!session });
        const response = await ctx.executeTool({ toolName: "bash", arguments: { cmd: command } });
        ctx.emitStreamChunk("tool.result", { adapter: spec.id, toolName: "bash", ok: response.ok });
        if (selection.probe) {
          const result = response.ok ? diagnosis(response.outputJson) : "failed";
          if (store.get(bot, "executor", turn.id)?.probe)
            store.put(bot, { kind: "executor", id: turn.id, body: { ...selection, result } });
          if (result !== "ready") throw new Error("EXECUTOR_PROBE_FAILED");
          return { summary: spec.label + " ready" };
        }
        if (!response.ok) throw new Error("EXTERNAL_EXECUTOR_FAILED");
        let handle;
        try {
          handle = sessionFrom(response.outputJson);
        } catch {
          throw new Error("EXTERNAL_EXECUTOR_FAILED");
        }
        const fresh = this.db.bots.get(bot.workspaceId, bot.id);
        if (
          !ctx.signal?.aborted &&
          fresh &&
          !fresh.disabled &&
          fresh.folders.some((f) => f.id === projectId && f.access === "write") &&
          !this.db.bots.archived(fresh, turn.threadId)
        ) {
          if (handle && spec.resumeArgs)
            store.put(bot, {
              kind: "session",
              id: binding,
              body: { session: handle, revision: digest(spec) },
            });
          else if (!session) store.remove(bot, "session", binding);
        }
        return { summary: spec.label + " completed" };
      },
    };
  }
}
