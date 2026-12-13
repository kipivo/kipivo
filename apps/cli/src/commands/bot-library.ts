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
      const global = args.includes("--global");
      const projects = args.flatMap((value, i) => {
        if (value !== "--project") return [];
        const project = args[i + 1];
        if (!project || project.startsWith("--")) throw new Error("Missing --project value");
        return [project];
      });
      if (projects.length && global) throw new Error("Choose --project or --global");
      if (projects.length > 1 && args[1] !== "preview")
        throw new Error("Choose a single --project");
      const projectId = global ? null : projects[0];
      const replaceId = flag("replace");
      const revision = flag("version");
      const version = revision === undefined ? undefined : Number(revision);
      if (version !== undefined && (!Number.isSafeInteger(version) || version < 1))
        throw new Error("Invalid --version");
      if (replaceId && !["save", "accept"].includes(args[1] ?? ""))
        throw new Error("Use --replace only when saving or accepting a memory");
      if (replaceId && !args.includes("--confirm"))
        throw new Error("Review the current memory and pass --confirm to replace it");
      if (replaceId && version === undefined)
        throw new Error("Pass --version from bot memory list");
      const replace =
        replaceId && version !== undefined
          ? { id: replaceId, version, confirm: true as const }
          : undefined;
      const query = flag("search");
      try {
        switch (args[1]) {
          case "list": {
            const source = flag("source");
            if (
              source !== undefined &&
              source !== "manual" &&
              source !== "chat" &&
              source !== "run"
            )
              throw new Error("Use --source manual, chat or run");
            return print(await library.memories({ ...scope, projectId, query, source }));
          }
          case "preview":
            return print(
              await library.memoryPreview({ ...scope, projectIds: projects, query: query ?? "" }),
            );
          case "source":
            return print(await library.memorySource({ ...scope, id: required("id") }));
          case "save": {
            if (id && projectId === undefined)
              throw new Error("Confirm scope with --project or --global");
            return print(
              await library.saveMemory({
                ...scope,
                id,
                text: required("text"),
                key: flag("key"),
                projectId: projectId ?? null,
                version: id ? version : undefined,
                replace,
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
                ...(replace ? { replace } : {}),
              }),
            );
          case "delete":
            return print(await library.removeMemory({ ...scope, id: required("id") }));
          default:
            throw new Error("Choose list, preview, source, save, accept, reject or delete");
        }
      } catch (error) {
        if (
          error instanceof Error &&
          ["BOT_MEMORY_CONFLICT", "BOT_MEMORY_STALE"].includes(error.message)
        ) {
          throw new Error(
            "Review bot memory list and confirm the current entry with --replace <id> --version <n> --confirm",
          );
        }
        throw error;
      }
    }
    default:
      throw new Error("Unknown Bot operation");
  }
}
