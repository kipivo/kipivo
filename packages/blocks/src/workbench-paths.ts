import { id } from "@kipivo/protocol";
import { z } from "zod";

const workspace = (workspaceId: string) => `/workspaces/${workspaceId}`;
const project = (workspaceId: string, projectId: string) =>
  `${workspace(workspaceId)}/projects/${projectId}`;
const task = (workspaceId: string, projectId: string, taskId: string) =>
  `${project(workspaceId, projectId)}/tasks/${taskId}`;

export const workbenchPaths = {
  workspace,
  project,
  task,
  run: (workspaceId: string, projectId: string, taskId: string, runId: string) =>
    `${task(workspaceId, projectId, taskId)}/runs/${runId}`,
  runners: (workspaceId: string) => `${workspace(workspaceId)}/runners`,
};

export const workbenchParams = {
  workspace: z.object({ workspaceId: id }),
  project: z.object({ projectId: id }),
  task: z.object({ taskId: id }),
  run: z.object({ runId: id }),
};

export const workbenchSearch = z.object({});
