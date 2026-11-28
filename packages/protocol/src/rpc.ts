import { oc } from "@orpc/contract";
import { z } from "zod";
import { expoPushToken, pushPlatform } from "./push";
import {
  artifactKind,
  capabilities,
  errorCode,
  eventCursor,
  executorName,
  id,
  label,
  modelName,
  prompt,
  runEvent,
  runStatus,
  sha,
} from "./run";

const rpc = oc.errors({
  INVALID_RUN_TRANSITION: {
    status: 409,
    data: z.object({ code: z.literal("invalid_run_transition") }),
  },
  STALE_HEAD: { status: 409, data: z.object({ code: z.literal("stale_head") }) },
  TRUNCATED_DIFF_UNCONFIRMED: {
    status: 409,
    data: z.object({ code: z.literal("truncated_diff_unconfirmed") }),
  },
});
const empty = z.object({});
const workspaceId = z.object({ workspaceId: id });
const projectId = z.object({ projectId: id });
const taskId = z.object({ taskId: id });
const runId = z.object({ runId: id });
const time = z.iso.datetime();
const workspace = z.object({ id, name: label });
const projectFields = z.object({
  name: label,
  repoUrl: z.string().trim().min(1).max(2_000),
  defaultBranch: label,
});
const project = projectFields.extend({ id, workspaceId: id });
const binding = z.object({ runnerId: id, projectId: id, localPath: z.string().min(1).max(4096) });
const bindingLinkInput = z.union([
  z.strictObject({ projectId: id, localPath: binding.shape.localPath }),
  z.strictObject({
    repoUrl: projectFields.shape.repoUrl,
    defaultBranch: projectFields.shape.defaultBranch,
    name: label.optional(),
    localPath: binding.shape.localPath,
  }),
]);
const runner = z.object({
  id,
  workspaceId: id,
  name: label,
  kind: z.enum(["local", "sandbox"]),
  capabilities: capabilities.nullable(),
  lastSeenAt: time.nullable(),
  online: z.boolean(),
  tokenPrefix: z.string().nullable(),
});
const runnerRegistration = z.object({
  runnerId: id,
  runnerToken: z.string(),
  tokenPrefix: z.string(),
});
const taskFields = z.object({ title: label, prompt });
const task = taskFields.extend({ id, projectId: id, status: z.enum(["open", "closed"]) });
const run = z.object({
  id,
  taskId: id,
  parentRunId: id.nullable(),
  runnerId: id.nullable(),
  executor: executorName,
  model: modelName.nullable(),
  branch: z.string().nullable(),
  baseSha: sha.nullable(),
  headSha: sha.nullable(),
  mergedSha: sha.nullable(),
  status: runStatus,
  feedback: z.string().nullable(),
  summary: z.string().nullable(),
  errorCode: errorCode.nullable(),
  createdAt: time,
  startedAt: time.nullable(),
  finishedAt: time.nullable(),
});
const artifact = z.object({ kind: artifactKind, content: z.string(), truncated: z.boolean() });

export const contract = {
  workspaces: { list: rpc.input(empty).output(z.array(workspace)) },
  runners: {
    list: rpc.input(workspaceId).output(z.array(runner)),
    register: rpc.input(workspaceId.extend({ name: label })).output(runnerRegistration),
    revoke: rpc.input(z.object({ runnerId: id })).output(empty),
  },
  projects: {
    list: rpc.input(workspaceId).output(z.array(project)),
    create: rpc.input(workspaceId.merge(projectFields)).output(project),
  },
  binding: {
    list: rpc.input(projectId).output(z.array(binding)),
    link: rpc.input(bindingLinkInput).output(binding.extend({ project })),
  },
  tasks: {
    list: rpc.input(projectId).output(z.array(task)),
    create: rpc.input(projectId.merge(taskFields)).output(task),
  },
  runs: {
    list: rpc.input(taskId).output(z.array(run)),
    get: rpc.input(runId).output(run),
    create: rpc
      .input(taskId.extend({ executor: executorName, model: modelName.optional() }))
      .output(run),
    cancel: rpc.input(runId).output(run),
    approve: rpc
      .input(runId.extend({ headSha: sha, confirmTruncated: z.boolean().optional() }))
      .output(run),
    reject: rpc.input(runId.extend({ feedback: prompt })).output(run),
    retry: rpc.input(runId).output(run),
    listArtifacts: rpc.input(runId).output(z.array(artifact)),
  },
  pushTokens: {
    register: rpc.input(z.object({ platform: pushPlatform, token: expoPushToken })).output(empty),
    unregister: rpc.input(z.object({ token: expoPushToken })).output(empty),
  },
  listEvents: rpc.input(runId.extend({ afterSeq: eventCursor })).output(z.array(runEvent)),
};

export type RpcInput = import("@orpc/contract").InferContractRouterInputs<typeof contract>;
export type RpcOutput = import("@orpc/contract").InferContractRouterOutputs<typeof contract>;
