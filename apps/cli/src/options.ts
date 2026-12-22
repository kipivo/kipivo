import { parseArgs, type ParseArgsOptionsConfig } from "node:util";
import { localModels, type Profile } from "@kipivo/agent/local";
import { defaultProfile, UsageError } from "./io.js";

export const string = { type: "string" } as const;

export function parse<const Options extends ParseArgsOptionsConfig>(
  args: string[],
  options: Options,
) {
  try {
    const { values, tokens } = parseArgs({
      args,
      options: { ...options, profile: string },
      tokens: true,
    });
    const seen = new Set<string>();
    for (const token of tokens) {
      if (token.kind !== "option" || seen.has(token.name)) throw new Error();
      seen.add(token.name);
    }
    return values;
  } catch {
    throw new UsageError("Invalid arguments.");
  }
}

export function profile(value: string = defaultProfile): Profile {
  if (value !== "dev" && value !== "prod") throw new UsageError("Expected --profile dev or prod.");
  return value;
}

export function required(value: string | undefined, flag: string) {
  if (!value?.trim()) throw new UsageError("Expected --" + flag + ".");
  return value;
}

export async function select(profile: Profile, selector?: string) {
  const models = await localModels(profile);
  if (!models.length) throw new UsageError("No models configured. Run models add first.");
  if (selector === undefined) return models[0]!;
  const exact = models.find((item) => item.id === selector);
  if (exact) return exact;
  const matches = models.filter((item) => item.name === selector || item.model === selector);
  if (matches.length !== 1)
    throw new UsageError("Unknown or ambiguous model. Use an ID from models.");
  return matches[0]!;
}
