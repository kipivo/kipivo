import type { AgentStep } from "@kipivo/client/agent";
import { z } from "zod";
import { settleSteps } from "./library.js";

const id = z.string().min(1).max(256);
const label = z.string().max(512);
const stamp = z.number().int().nonnegative();
const message = z.object({ role: z.enum(["user", "assistant"]), text: z.string() });
const step = z.object({
  id: z.number().int().positive(),
  kind: z.enum(["list", "read", "search", "browser", "edit", "command", "check", "tool"]),
  status: z.enum(["running", "succeeded", "failed", "denied", "interrupted", "unknown"]),
  file: label.optional(),
}) satisfies z.ZodType<AgentStep>;

const run = z.object({
  at: stamp,
  started: stamp,
  ended: stamp.optional(),
  status: z.enum(["running", "done", "failed", "stopped", "interrupted"]),
  steps: z.array(step).max(512),
  model: label,
  references: z.array(label).max(12),
  review: z.boolean(),
  task: id.optional(),
  acknowledged: z.boolean().optional(),
});

const task = z.object({
  id,
  goal: z.string().min(1).max(16_000),
  criteria: z.string().max(1500),
  role: z.enum(["message", "implement", "review", "verify"]),
  model: label,
  owner: label,
  status: z.enum(["queued", "running", "blocked", "review", "done", "canceled"]),
  at: stamp.optional(),
  due: stamp.optional(),
  after: id.optional(),
  afterTurn: stamp.optional(),
  review: z.boolean(),
  temporary: z.boolean(),
});
const memory = z.object({
  goal: z.string().max(1500),
  constraints: z.string().max(1500),
  decisions: z.string().max(1500),
  references: z.string().max(1500).default(""),
});
const project = z.object({ key: id, label, memory });
const thread = z.object({
  id,
  project: id.nullable(),
  title: label,
  pinned: z.boolean(),
  hidden: z.boolean(),
  unread: z.boolean(),
  updated: stamp,
  messages: z.array(message),
  runs: z.array(run),
  tasks: z.array(task),
  decisions: z.record(z.string().regex(/^\d+\.\d+$/), z.enum(["applied", "dismissed"])),
});
const library = z.object({
  version: z.literal(1),
  threads: z.array(thread),
  projects: z.array(project),
});

export type Library = z.infer<typeof library>;
export type Thread = z.infer<typeof thread>;
export type Project = z.infer<typeof project>;
export type Run = z.infer<typeof run>;
export type Task = z.infer<typeof task>;
export type Memory = z.infer<typeof memory>;

// Parsing is also an allowlist. In particular we never serialize provider prompts,
// pending file contents, permission state, draft attachments or resume handles.
export function encodeLibrary(data: Library) {
  const clean = library.parse(data);
  for (const thread of clean.threads) {
    thread.tasks = thread.tasks.filter((t) => !t.temporary || t.at !== undefined);
  }
  clean.threads = clean.threads.filter((t) => t.title || t.messages.length || t.tasks.length);
  return JSON.stringify(clean);
}

export function decodeLibrary(content: string): Library {
  const data = library.parse(JSON.parse(content));
  const projects = new Set(data.projects.map((p) => p.key));
  if (
    projects.size !== data.projects.length ||
    new Set(data.threads.map((t) => t.id)).size !== data.threads.length
  )
    throw new Error("Invalid library");
  for (const t of data.threads) {
    const users = t.messages.flatMap((m, i) => (m.role === "user" ? [i] : []));
    if (
      (t.project && !projects.has(t.project)) ||
      users.length !== t.runs.length ||
      t.runs.some((r, i) => r.at !== users[i]) ||
      new Set(t.tasks.map((task) => task.id)).size !== t.tasks.length
    )
      throw new Error("Invalid conversation");
    for (const r of t.runs) {
      if (r.status === "running") {
        r.status = "interrupted";
        t.unread = true;
      }
      r.steps = settleSteps(r.steps, r.status !== "done");
    }
    // On restart every pending operation needs a new explicit user action.
    for (const task of t.tasks) {
      if (task.status === "running" || task.status === "queued") task.status = "blocked";
    }
  }
  return data;
}
