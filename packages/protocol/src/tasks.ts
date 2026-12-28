import { z } from "zod";

export const ownerSchema = z.union([z.literal("guest"), z.string().regex(/^[0-9a-f]{64}$/)]);
export const maxPrompt = 16_000;
export const maxTitle = 100;
export const maxTimestamp = 8_640_000_000_000_000;
export const maxTasks = 100;
export const maxAnswer = 128 * 1024;
const id = z.uuid();
const attempt = z.int().positive();
const time = z.int().nonnegative().max(maxTimestamp);
const cursor = z.string().regex(/^[a-f0-9-]{36}:\d{1,16}$/);
const goal = z
  .string()
  .trim()
  .min(1)
  .max(maxPrompt * 2)
  .refine((s) => [...s].length <= maxPrompt);
const title = z.string().trim().max(maxTitle);

export const taskSchema = z.strictObject({
  id,
  title,
  attempt,
  project: z.string().min(1).max(512),
  model: z.string().min(1).max(256),
  createdAt: time,
  updatedAt: time,
  dueAt: time.nullable(),
  status: z.enum(["queued", "running", "completed", "canceled", "failed", "interrupted"]),
  activity: z.enum(["working", "list", "read", "compacting"]).nullable(),
  error: z.enum(["model", "project", "limit", "timeout", "request"]).nullable(),
});
export type Task = z.infer<typeof taskSchema>;

export const actionSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("sync"), cursor: cursor.nullable() }),
  z.strictObject({ type: z.literal("start") }),
  z.strictObject({ type: z.literal("stop") }),
  z.strictObject({
    type: z.literal("submit"),
    id,
    title,
    goal,
    provider: id,
    project: z.string().min(1).max(8192),
    dueAt: time.nullable(),
  }),
  z.strictObject({ type: z.literal("get"), id }),
  z.strictObject({ type: z.literal("cancel"), id, attempt }),
  z.strictObject({ type: z.literal("retry"), id, attempt }),
  z.strictObject({ type: z.literal("remove"), id, attempt }),
]);
export type Action = z.infer<typeof actionSchema>;
export type Submission = Extract<Action, { type: "submit" }>;

// A project path is supplied by the local CLI or native host, never by a WebView.
// Only the host and the private IPC peer handle the connection key.
export const requestSchema = z.strictObject({
  version: z.literal(1),
  key: z.string().regex(/^[a-f0-9]{64}$/),
  owner: ownerSchema,
  action: actionSchema,
});
export const responseSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("snapshot"), cursor, tasks: z.array(taskSchema).max(maxTasks) }),
  z.strictObject({
    type: z.literal("changes"),
    cursor,
    changes: z
      .array(
        z.strictObject({
          id,
          task: taskSchema.nullable(),
        }),
      )
      .max(256),
  }),
  z.strictObject({
    type: z.literal("detail"),
    task: taskSchema,
    goal,
    answer: z.string().max(maxAnswer).nullable(),
  }),
  z.strictObject({ type: z.literal("ok") }),
  z.strictObject({ type: z.literal("offline") }),
  z.strictObject({
    type: z.literal("error"),
    reason: z.enum([
      "invalid",
      "unavailable",
      "missing",
      "conflict",
      "full",
      "model",
      "project",
      "busy",
    ]),
  }),
]);
export type Response = z.infer<typeof responseSchema>;
export type Detail = Extract<Response, { type: "detail" }>;
export type Reason = Extract<Response, { type: "error" }>["reason"];
