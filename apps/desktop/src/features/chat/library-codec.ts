import type { AgentStep } from "@kipivo/client/agent";
import { z } from "zod";
import { promptLimit } from "../../lib/agent.js";
import { settleSteps } from "./library.js";

const maxIdLength = 256;
const maxLabelLength = 512;
export const maxThreadTitle = 90;
export const maxTaskGoal = 8000;
export const maxCriteriaLength = 1500;
export const maxMemoryLength = 1500;
const maxRunSteps = 512;
const maxRunReferences = 12;

const id = z.string().min(1).max(maxIdLength);
const label = z.string().max(maxLabelLength);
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
  steps: z.array(step).max(maxRunSteps),
  model: label,
  references: z.array(label).max(maxRunReferences),
  review: z.boolean(),
  task: id.optional(),
  acknowledged: z.boolean().optional(),
});

const task = z.object({
  id,
  goal: z.string().min(1).max(promptLimit),
  criteria: z.string().max(maxCriteriaLength),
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
  goal: z.string().max(maxMemoryLength),
  constraints: z.string().max(maxMemoryLength),
  decisions: z.string().max(maxMemoryLength),
  references: z.string().max(maxMemoryLength).default(""),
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

function assertBounds(condition: boolean): asserts condition {
  if (!condition) throw new Error("Invalid library");
}

function checkString(value: unknown, max: number, min = 0): string {
  assertBounds(typeof value === "string" && value.length >= min && value.length <= max);
  return value;
}

function checkStamp(value: unknown): number {
  assertBounds(typeof value === "number" && Number.isInteger(value) && value >= 0);
  return value;
}

function checkBool(value: unknown): boolean {
  assertBounds(typeof value === "boolean");
  return value;
}

const stepKinds = new Set([
  "list",
  "read",
  "search",
  "browser",
  "edit",
  "command",
  "check",
  "tool",
]);
const stepStatuses = new Set([
  "running",
  "succeeded",
  "failed",
  "denied",
  "interrupted",
  "unknown",
]);
const runStatuses = new Set(["running", "done", "failed", "stopped", "interrupted"]);
const taskRoles = new Set(["message", "implement", "review", "verify"]);
const taskStatuses = new Set(["queued", "running", "blocked", "review", "done", "canceled"]);

// Explicit allowlist + bounds validation on the hot save path, avoiding full Zod
// schema traversal over every message on each write while guaranteeing that private
// provider prompts, pending attachments, permission grants and resume handles never serialize.
export function encodeLibrary(data: Library) {
  assertBounds(data.version === 1 && Array.isArray(data.threads) && Array.isArray(data.projects));
  const threads: Thread[] = [];
  for (const item of data.threads) {
    assertBounds(
      Array.isArray(item.tasks) && Array.isArray(item.messages) && Array.isArray(item.runs),
    );
    const cleanTasks: Task[] = [];
    for (const t of item.tasks) {
      if (t.temporary && t.at === undefined) continue;
      assertBounds(taskRoles.has(t.role) && taskStatuses.has(t.status));
      const entry: Task = {
        id: checkString(t.id, maxIdLength, 1),
        goal: checkString(t.goal, promptLimit, 1),
        criteria: checkString(t.criteria, maxCriteriaLength),
        role: t.role,
        model: checkString(t.model, maxLabelLength),
        owner: checkString(t.owner, maxLabelLength),
        status: t.status,
        review: checkBool(t.review),
        temporary: checkBool(t.temporary),
      };
      if (t.at !== undefined) entry.at = checkStamp(t.at);
      if (t.due !== undefined) entry.due = checkStamp(t.due);
      if (t.after !== undefined) entry.after = checkString(t.after, maxIdLength, 1);
      if (t.afterTurn !== undefined) entry.afterTurn = checkStamp(t.afterTurn);
      cleanTasks.push(entry);
    }
    const title = checkString(item.title, maxLabelLength);
    if (!title && !item.messages.length && !cleanTasks.length) continue;
    const messages = item.messages.map((m) => {
      assertBounds((m.role === "user" || m.role === "assistant") && typeof m.text === "string");
      return { role: m.role, text: m.text };
    });
    const runs: Run[] = item.runs.map((r) => {
      assertBounds(
        runStatuses.has(r.status) &&
          Array.isArray(r.steps) &&
          r.steps.length <= maxRunSteps &&
          Array.isArray(r.references) &&
          r.references.length <= maxRunReferences,
      );
      const entry: Run = {
        at: checkStamp(r.at),
        started: checkStamp(r.started),
        status: r.status,
        steps: r.steps.map((s) => {
          assertBounds(
            Number.isInteger(s.id) &&
              s.id > 0 &&
              stepKinds.has(s.kind) &&
              stepStatuses.has(s.status),
          );
          return s.file !== undefined
            ? {
                id: s.id,
                kind: s.kind,
                status: s.status,
                file: checkString(s.file, maxLabelLength),
              }
            : { id: s.id, kind: s.kind, status: s.status };
        }),
        model: checkString(r.model, maxLabelLength),
        references: r.references.map((ref) => checkString(ref, maxLabelLength)),
        review: checkBool(r.review),
      };
      if (r.ended !== undefined) entry.ended = checkStamp(r.ended);
      if (r.task !== undefined) entry.task = checkString(r.task, maxIdLength, 1);
      if (r.acknowledged !== undefined) entry.acknowledged = checkBool(r.acknowledged);
      return entry;
    });
    const decisions: Thread["decisions"] = {};
    for (const [k, v] of Object.entries(item.decisions)) {
      assertBounds(/^\d+\.\d+$/.test(k) && (v === "applied" || v === "dismissed"));
      decisions[k] = v;
    }
    threads.push({
      id: checkString(item.id, maxIdLength, 1),
      project: item.project === null ? null : checkString(item.project, maxIdLength, 1),
      title,
      pinned: checkBool(item.pinned),
      hidden: checkBool(item.hidden),
      unread: checkBool(item.unread),
      updated: checkStamp(item.updated),
      messages,
      runs,
      tasks: cleanTasks,
      decisions,
    });
  }
  const projects: Project[] = data.projects.map((p) => ({
    key: checkString(p.key, maxIdLength, 1),
    label: checkString(p.label, maxLabelLength),
    memory: {
      goal: checkString(p.memory.goal, maxMemoryLength),
      constraints: checkString(p.memory.constraints, maxMemoryLength),
      decisions: checkString(p.memory.decisions, maxMemoryLength),
      references: checkString(p.memory.references ?? "", maxMemoryLength),
    },
  }));
  return JSON.stringify({ version: 1, threads, projects });
}

const envelope = z.object({
  version: z.literal(1),
  threads: z.array(z.unknown()),
  projects: z.array(project),
});

function validateAndNormalizeThread(t: Thread, projects: Set<string>): boolean {
  const users = t.messages.flatMap((m, i) => (m.role === "user" ? [i] : []));
  if (
    (t.project && !projects.has(t.project)) ||
    users.length !== t.runs.length ||
    t.runs.some((r, i) => r.at !== users[i]) ||
    new Set(t.tasks.map((task) => task.id)).size !== t.tasks.length
  ) {
    return false;
  }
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
  return true;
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
    if (!validateAndNormalizeThread(t, projects)) throw new Error("Invalid conversation");
  }
  return data;
}

// Isolate single-thread corruption on load when sibling threads are intact.
// Ambiguous IDs, corrupt envelopes, or files where every thread is invalid still fail closed.
export function decodeLibraryWithRecovery(content: string): { data: Library; skipped: number } {
  const parsed = envelope.parse(JSON.parse(content));
  const projects = new Set(parsed.projects.map((p) => p.key));
  if (projects.size !== parsed.projects.length) throw new Error("Invalid library");
  const seenIds = new Set<string>();
  const threads: Thread[] = [];
  let skipped = 0;
  for (const raw of parsed.threads) {
    if (raw && typeof raw === "object" && "id" in raw && typeof raw.id === "string") {
      if (seenIds.has(raw.id)) throw new Error("Invalid library");
      seenIds.add(raw.id);
    }
    const result = thread.safeParse(raw);
    if (!result.success || !validateAndNormalizeThread(result.data, projects)) {
      skipped++;
      continue;
    }
    threads.push(result.data);
  }
  if (parsed.threads.length > 0 && threads.length === 0) throw new Error("Invalid conversation");
  return { data: { version: 1, projects: parsed.projects, threads }, skipped };
}
