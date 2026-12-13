import type { CoreRpcClient } from "@kipivo/client";

export function botFlags(args: readonly string[], { allowEmpty = false } = {}) {
  const flag = (name: string) => {
    const index = args.indexOf("--" + name);
    if (index < 0) return undefined;
    const value = args[index + 1];
    if (value === undefined || (!allowEmpty && !value) || value.startsWith("--"))
      throw new Error("Missing value for --" + name);
    return value;
  };
  const required = (name: string) => {
    const value = flag(name);
    if (!value) throw new Error("Missing --" + name);
    return value;
  };

  return { flag, required };
}
export async function resolveBotScope(client: CoreRpcClient, botId: string, workspaceId?: string) {
  const ws =
    workspaceId ?? (await client.bots.list({})).find((bot) => bot.id === botId)?.workspaceId;
  if (!ws) throw new Error("Unknown Bot");
  return { workspaceId: ws, botId };
}
export function projectSelection(args: readonly string[]) {
  const projects = args.flatMap((arg, i) => {
    if (arg !== "--project") return [];
    const value = args[i + 1];
    if (!value || value.startsWith("--")) throw new Error("Missing --project value");
    return [value];
  });
  const target = () => {
    if (projects.length !== 1) throw new Error("Select exactly one --project");
    return projects[0]!;
  };

  return { projects, target };
}
export type BotCommand = ReturnType<typeof botFlags> &
  ReturnType<typeof projectSelection> & {
    args: readonly string[];
    scope: Awaited<ReturnType<typeof resolveBotScope>>;
    print: (value: unknown) => void;
  };
export type BotToolCommand = BotCommand & { command: string; confirm: () => void };
