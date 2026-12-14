import type { CoreRpcClient } from "@kipivo/client";
import type { BotToolCommand } from "./bot-command.js";
export async function runBotMcp(
  api: CoreRpcClient["botMcp"],
  { scope, command, flag, required: need, confirm, print }: BotToolCommand,
) {
  if (command === "list") return print(await api.list(scope));
  if (command === "history") return print(await api.history({ ...scope, before: flag("before") }));
  const decision = () => ({ id: need("id"), digest: need("digest") });
  if (command === "catalog") return print(await api.catalog(scope));
  if (command === "activity")
    return print(await api.activity({ ...scope, requestId: flag("request") }));
  if (command === "configure" || command === "probe") {
    const target = { ...scope, key: need("source"), revision: need("revision") };
    if (command === "probe") return print(await api.probe(target));
    confirm();
    const names = (value: string) => (value === "none" ? [] : value.split(","));
    const scheduled = flag("scheduled") ?? "off";
    if (!["on", "off"].includes(scheduled)) throw Error("Use --scheduled on or off");
    return print(
      await api.configure({
        ...target,
        allowed: names(need("allow")),
        skills: names(flag("skills") ?? "none"),
        scheduled: scheduled === "on",
        confirm: true,
      }),
    );
  }
  if (command === "approve" || command === "decline") {
    confirm();
    return print(await api.decide({ ...scope, ...decision(), approve: command === "approve" }));
  }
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
  throw new Error(
    "Choose catalog, configure, probe, activity, approve, decline, list, install, permissions, remove, preview, invoke, cancel or history",
  );
}
