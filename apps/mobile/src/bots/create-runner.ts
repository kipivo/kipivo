import type { RpcOutput } from "@kipivo/protocol";

type Runner = Pick<RpcOutput["runners"]["list"][number], "id" | "kind" | "online" | "tokenPrefix">;

export function localRunnerChoices<T extends Runner>(runners: readonly T[]) {
  return runners.filter(({ kind, tokenPrefix }) => kind === "local" && tokenPrefix !== null);
}

export function preferredRunnerForDraft(runners: readonly Runner[], selection?: string | null) {
  if (selection !== undefined) return selection;
  const online = runners.filter((runner) => runner.online);
  return online.length === 1 ? online[0]!.id : null;
}
