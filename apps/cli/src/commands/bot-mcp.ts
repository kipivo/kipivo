import type { CoreRpcClient } from "@kipivo/client";
import type { BotMcpScope } from "@kipivo/protocol/domain";
export async function runBotMcp(
  api: CoreRpcClient["botMcp"],
  scope: BotMcpScope,
  command: string,
  flag: (name: string) => string | undefined,
  need: (name: string) => string,
  confirm: () => void,
  print: (value: unknown) => void,
) {
  if (command === "list") return print(await api.list(scope));
  if (command === "history") return print(await api.history({ ...scope, before: flag("before") }));
  const decision = () => ({ id: need("id"), digest: need("digest") });
  if (command === "cancel") return print(await api.cancel({ ...scope, ...decision() }));
  if (command !== "preview") confirm();
  const target = {
    ...scope,
    serverId: need("server"),
    version: Number(command === "install" ? (flag("version") ?? 0) : need("version")),
  };
  if (command === "install")
    return print(await api.install({ ...target, endpoint: need("endpoint"), confirm: true }));
  if (command === "remove") return print(await api.remove({ ...target, confirm: true }));
  if (command === "permissions") {
    const names = need("allow");
    return print(
      await api.permissions({
        ...target,
        allowed: names === "none" ? [] : names.split(","),
        confirm: true,
      }),
    );
  }
  const input = { ...target, tool: need("tool"), args: flag("args") ?? "{}" };
  if (command === "preview") return print(await api.preview(input));
  if (command === "invoke")
    return print(await api.invoke({ ...input, ...decision(), confirm: true }));
  throw new Error("Choose list, install, permissions, remove, preview, invoke, cancel or history");
}
