import type { CoreRpcClient } from "@kipivo/client";
export async function runBotLibrary(
  client: CoreRpcClient,
  scope: { workspaceId: string; botId: string },
  args: readonly string[],
  flag: (key: string) => string | undefined,
  required: (key: string) => string,
  print: (value: unknown) => void,
) {
  const library = client.botLibrary;
  const confirmed = () => {
    if (!args.includes("--confirm"))
      throw new Error("Review the selected Bot and pass --confirm to proceed");
    return { ...scope, confirm: true as const };
  };
  const toggle = (positive: string, negative: string) => {
    const yes = args.includes("--" + positive),
      no = args.includes("--" + negative);
    if (yes && no) throw new Error("Choose either --" + positive + " or --" + negative);
    return yes ? true : no ? false : undefined;
  };
  switch (args[0]) {
    case "threads":
      return print(
        await library.threads({
          ...scope,
          query: flag("search"),
          archived: args.includes("--archived"),
        }),
      );
    case "thread": {
      const title = flag("title"),
        pinned = toggle("pin", "unpin"),
        archived = toggle("archive", "restore");
      if (!title && pinned === undefined && archived === undefined)
        throw new Error("Choose --title, --pin, --unpin, --archive or --restore");
      return print(
        await library.editThread({
          ...scope,
          threadId: required("thread"),
          title,
          pinned,
          archived,
        }),
      );
    }
    case "copy":
      return print(await library.copy({ ...scope, name: required("name") }));
    case "disable":
      return print(await library.disable(confirmed()));
    case "enable":
      return print(await library.enable(scope));
    case "delete":
      return print(await library.remove(confirmed()));
    case "memory": {
      const id = flag("id");
      switch (args[1]) {
        case "list":
          return print(await library.memories(scope));
        case "save": {
          if (id && !flag("project") && !args.includes("--global"))
            throw new Error("Confirm scope with --project or --global");
          if (flag("project") && args.includes("--global"))
            throw new Error("Choose --project or --global");
          return print(
            await library.saveMemory({
              ...scope,
              id,
              text: required("text"),
              projectId: flag("project") ?? null,
            }),
          );
        }
        case "accept":
        case "reject":
          return print(
            await library.decideMemory({
              ...scope,
              turnId: required("turn"),
              accept: args[1] === "accept",
            }),
          );
        case "delete":
          return print(await library.removeMemory({ ...scope, id: required("id") }));
        default:
          throw new Error("Choose list, save, accept, reject or delete");
      }
    }
    default:
      throw new Error("Unknown Bot operation");
  }
}
