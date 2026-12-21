import { realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { createKernel, type Update } from "./kernel.ts";
import type { ModelConfig } from "./model.ts";
import { connectionFor, settings } from "./providers.ts";

export type { Failure, Update } from "./kernel.ts";
export type Profile = "dev" | "prod";

type ModelAction =
  | { type: "list" }
  | ({ type: "save"; name: string } & ModelConfig)
  | { type: "remove"; id: string };

function directory(profile: Profile) {
  if (profile !== "dev" && profile !== "prod") throw new Error("Unknown profile");
  return join(homedir(), profile === "dev" ? ".kipivo-dev" : ".kipivo");
}

export function localModels(profile: Profile, action: ModelAction = { type: "list" }) {
  return settings(directory(profile), action);
}

// Local CLI callers can select a saved connection and a project, never a write grant.
export async function openReadOnlyChat(
  input: { profile: Profile; id: string; project: string },
  emit: (event: Update) => void,
) {
  const root = await realpath(input.project);
  if (!(await stat(root)).isDirectory()) throw new Error("Invalid project");
  const connection = await connectionFor(directory(input.profile), input.id);
  return createKernel(connection, { root, access: "readOnly" }, emit);
}
