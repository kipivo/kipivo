import { parseArgs, type ParseArgsOptionsConfig } from "node:util";
import { localModels, type Profile } from "@kipivo/agent/local";
import { chat } from "./chat.ts";
import { defaultProfile, label, readInput, UsageError } from "./io.ts";

const string = { type: "string" } as const;

function parse<const Options extends ParseArgsOptionsConfig>(args: string[], options: Options) {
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

function profile(value: string = defaultProfile): Profile {
  if (value !== "dev" && value !== "prod") throw new UsageError("Expected --profile dev or prod.");
  return value;
}

function required(value: string | undefined, flag: string) {
  if (!value?.trim()) throw new UsageError("Expected --" + flag + ".");
  return value;
}

async function select(profile: Profile, selector?: string) {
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

async function add(args: string[]) {
  const flags = parse(args, {
    name: string,
    model: string,
    "base-url": string,
    "context-window": string,
    "key-stdin": { type: "boolean" },
  });
  const target = profile(flags.profile);
  const name = required(flags.name, "name");
  const model = required(flags.model, "model");
  const baseUrl = required(flags["base-url"], "base-url");
  const contextWindow = Number(flags["context-window"] ?? 32768);
  if (!Number.isSafeInteger(contextWindow) || contextWindow < 8192 || contextWindow > 2_000_000)
    throw new UsageError("Expected --context-window between 8192 and 2000000.");
  if (flags["key-stdin"] && process.stdin.isTTY)
    throw new UsageError("Pipe a key into --key-stdin.");
  const apiKey = flags["key-stdin"] ? await readInput(4096) : "";
  const [added] = await localModels(target, {
    type: "save",
    name,
    model,
    baseUrl,
    contextWindow,
    apiKey,
  });
  console.log("Saved " + added!.id);
}

export async function run([group, ...args]: string[]) {
  if (group === "chat") {
    const flags = parse(args, { project: string, model: string });
    const project = required(flags.project, "project");
    const target = profile(flags.profile);
    const { id, name } = await select(target, flags.model);
    return chat({ profile: target, project, id, name });
  }
  if (args[0] === "add") {
    await add(args.slice(1));
  } else if (args[0] === "remove") {
    const flags = parse(args.slice(1), { id: string });
    await localModels(profile(flags.profile), { type: "remove", id: required(flags.id, "id") });
    console.log("Removed model connection.");
  } else {
    const flags = parse(args[0] === "list" ? args.slice(1) : args, {});
    const models = await localModels(profile(flags.profile));
    if (!models.length) console.log("No models configured. Run models add to connect one.");
    for (const [index, model] of models.entries()) {
      console.log([index === 0 ? "*" : " ", model.id, label(model.name), model.model].join("\t"));
    }
  }
  return 0;
}
