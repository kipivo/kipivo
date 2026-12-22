import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { createInterface } from "node:readline/promises";
import { setTimeout as delay } from "node:timers/promises";
import { profileDirectory, type Profile } from "@kipivo/agent/local";
import {
  maxPrompt,
  maxTitle,
  taskClient,
  TaskError,
  type Reason,
  type Task,
} from "@kipivo/client/tasks";
import { localRequest } from "@kipivo/link";
import { z } from "zod";
import { label, printable, readInput, UsageError } from "../io.js";
import { parse, profile, required, select, string } from "../options.js";
import { stopOrphan } from "./serve.js";

const errors: Record<Reason | "offline", string> = {
  invalid: "Invalid task request.",
  unavailable: "The local service is unavailable. Check service status and profile permissions.",
  missing: "Task not found in the guest workspace.",
  conflict: "This task has changed or the ID has already been used.",
  full: "Remove old tasks before submitting another.",
  model: "The saved model connection is unavailable.",
  project: "The project directory is unavailable.",
  busy: "Another workspace has pending work.",
  offline: "The service is stopped. Run service start first.",
};

function launch(target: Profile, recover: boolean) {
  const env = { ...process.env };
  delete env.NODE_OPTIONS;
  delete env.NODE_PATH;
  const args = [process.argv[1]!, "serve", "--profile", target];
  if (recover) args.push("--recover");
  const child = spawn(process.execPath, args, {
    cwd: homedir(),
    env,
    stdio: "ignore",
    detached: true,
    windowsHide: true,
  });
  child.on("error", () => {}); // Readiness is checked through the local endpoint.
  child.unref();
}

function client(target: Profile) {
  return taskClient(async (action) => {
    const result = await localRequest(profileDirectory(target), { owner: "guest", action }, () =>
      launch(target, action.type === "sync"),
    );
    if (action.type === "stop" && result.type === "offline") return stopOrphan(target);
    return result;
  });
}

function identifier(value: string | undefined) {
  const id = required(value, "id");
  if (!z.uuid().safeParse(id).success) throw new UsageError("Expected a task UUID.");
  return id.toLowerCase();
}

function scheduledTime(value: string | undefined) {
  if (value === undefined) return null;
  const timestamp = z.iso
    .datetime({ offset: true })
    .or(z.iso.datetime({ offset: true, precision: -1 }));
  if (!timestamp.safeParse(value).success)
    throw new UsageError("Expected an ISO date and time with a UTC offset for --at.");
  return Date.parse(value);
}

function describe(task: Task) {
  const due = task.status === "queued" && task.dueAt ? new Date(task.dueAt).toISOString() : "";
  return [
    task.id,
    task.status,
    task.error ?? task.activity ?? "",
    task.project,
    task.model,
    task.title,
    due,
  ]
    .map(label)
    .join("\t")
    .trimEnd();
}

async function service([command, ...args]: string[]) {
  const api = client(profile(parse(args, {}).profile));
  if (command === "start" || command === "stop") {
    await api.change({ type: command });
    console.log(command === "start" ? "Service running." : "Service stopped.");
  } else if (command === "status") {
    const { tasks } = await api.sync();
    const pending = tasks.filter((task) => task.status === "running" || task.status === "queued");
    console.log("Service running. Pending guest tasks: " + pending.length);
  } else throw new UsageError("Expected service start, status or stop.");
  return 0;
}

async function instruction() {
  if (!process.stdin.isTTY) return readInput(maxPrompt);
  const input = createInterface({ input: process.stdin, output: process.stderr, historySize: 0 });
  try {
    const text = (await input.question("Read-only task (saved locally)> ")).trim();
    if (!text || [...text].length > maxPrompt)
      throw new UsageError(`Expected 1 to ${maxPrompt} characters.`);
    return text;
  } finally {
    input.close();
  }
}

async function submit(args: string[]) {
  const flags = parse(args, {
    project: string,
    model: string,
    title: string,
    at: string,
    id: string,
    background: { type: "boolean" },
  });
  const target = profile(flags.profile);
  const id = flags.id === undefined ? randomUUID() : identifier(flags.id);
  const dueAt = scheduledTime(flags.at);
  const title = flags.title?.trim() ?? "";
  if (title.length > maxTitle)
    throw new UsageError(`Use at most ${maxTitle} characters for --title.`);
  const project = await realpath(required(flags.project, "project")).catch(() => {
    throw new TaskError("project");
  });
  const model = await select(target, flags.model);
  const goal = await instruction();
  await client(target).change({
    type: "submit",
    project,
    provider: model.id,
    title,
    goal,
    dueAt,
    id,
  });
  console.log(id);
  return 0;
}

async function tasks([command, ...args]: string[]) {
  if (command === "add") return submit(args);
  if (command === "list") {
    const api = client(profile(parse(args, {}).profile));
    const list = await api.sync();
    for (const item of list.tasks) console.log(describe(item));
    return 0;
  }
  const flags = parse(args, { id: string });
  const id = identifier(flags.id);
  const api = client(profile(flags.profile));
  if (command === "show") {
    const detail = await api.get(id);
    console.log(describe(detail.task));
    if (detail.answer) console.log(printable(detail.answer));
    return 0;
  }
  if (command !== "cancel" && command !== "retry" && command !== "remove" && command !== "wait")
    throw new UsageError("Unknown tasks command.");
  let list = await api.sync();
  for (;;) {
    const task = list.tasks.find((item) => item.id === id);
    if (!task) throw new TaskError("missing");
    if (command !== "wait") {
      await api.change({ type: command, id, attempt: task.attempt });
      console.log(id);
      return 0;
    }
    if (task.status === "completed") {
      const result = await api.get(id);
      if (!result.answer) throw new TaskError("conflict");
      console.log(printable(result.answer));
      return 0;
    }
    if (task.status !== "queued" && task.status !== "running") {
      console.error(task.error ? task.status + " (" + task.error + ")" : task.status);
      return 1;
    }
    await delay(500);
    list = await api.sync(list);
  }
}

export async function background(group: string, args: string[]) {
  try {
    if (group === "service") return await service(args);
    if (group === "chat") return await submit(args);
    return await tasks(args);
  } catch (error) {
    if (error instanceof UsageError) throw error;
    const reason = error instanceof TaskError ? error.reason : "unavailable";
    if (reason === "offline" && group === "service" && args[0] === "status") {
      console.log("Service stopped.");
      return 0;
    }
    console.error(errors[reason]);
    return 1;
  }
}
