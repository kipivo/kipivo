import { id } from "@kipivo/protocol";
import { z } from "zod";

const workspace = (workspaceId: string) => `/workspaces/${workspaceId}`;
const project = (workspaceId: string, projectId: string) =>
  `${workspace(workspaceId)}/projects/${projectId}`;
const task = (workspaceId: string, projectId: string, taskId: string) =>
  `${project(workspaceId, projectId)}/tasks/${taskId}`;

const bots = (workspaceId: string) => `${workspace(workspaceId)}/bots`;

export const workbenchPaths = {
  workspace,
  bots,
  bot: (workspaceId: string, botId: string) => `${bots(workspaceId)}/${botId}`,
  activity: (workspaceId: string) => `${workspace(workspaceId)}/activity`,
  project,
  task,
  run: (workspaceId: string, projectId: string, taskId: string, runId: string) =>
    `${task(workspaceId, projectId, taskId)}/runs/${runId}`,
  settings: (workspaceId: string) => `${workspace(workspaceId)}/settings`,
  integrations: (workspaceId: string) => `${workspace(workspaceId)}/integrations`,
  runners: (workspaceId: string) => `${workspace(workspaceId)}/runners`,
};

export const workbenchParams = {
  bot: z.object({ botId: id }),
  workspace: z.object({ workspaceId: id }),
  project: z.object({ projectId: id }),
  task: z.object({ taskId: id }),
  run: z.object({ runId: id }),
};

export const workbenchSearch = z.object({});
