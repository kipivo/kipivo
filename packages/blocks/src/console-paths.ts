import { id } from "@kipivo/protocol";
import { z } from "zod";

const home = "/console";
const workspace = (workspaceId: string) => `${home}/workspaces/${workspaceId}`;
const project = (workspaceId: string, projectId: string) =>
  `${workspace(workspaceId)}/projects/${projectId}`;
const task = (workspaceId: string, projectId: string, taskId: string) =>
  `${project(workspaceId, projectId)}/tasks/${taskId}`;

const bots = (workspaceId: string) => `${workspace(workspaceId)}/bots`;

export const consolePaths = {
  home,
  workspace,
  bots,
  isBots: (workspaceId: string, pathname: string) =>
    pathname === bots(workspaceId) || pathname.startsWith(bots(workspaceId) + "/"),
  bot: (workspaceId: string, botId: string) => `${bots(workspaceId)}/${botId}`,
  activity: (workspaceId: string) => `${workspace(workspaceId)}/activity`,
  project,
  task,
  run: (workspaceId: string, projectId: string, taskId: string, runId: string) =>
    `${task(workspaceId, projectId, taskId)}/runs/${runId}`,
  settings: (workspaceId: string) => `${workspace(workspaceId)}/settings`,
  integrations: (workspaceId: string) => `${workspace(workspaceId)}/integrations`,
  plugins: (workspaceId: string) => `${workspace(workspaceId)}/plugins`,
  files: (workspaceId: string) => `${workspace(workspaceId)}/files`,
  routines: (workspaceId: string) => `${workspace(workspaceId)}/routines`,
  runners: (workspaceId: string) => `${workspace(workspaceId)}/runners`,
};

export const consoleParams = {
  bot: z.object({ botId: id }),
  workspace: z.object({ workspaceId: id }),
  project: z.object({ projectId: id }),
  task: z.object({ taskId: id }),
  run: z.object({ runId: id }),
};

export const consoleSearch = z.object({});
