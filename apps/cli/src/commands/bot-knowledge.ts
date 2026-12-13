import type { CoreRpcClient } from "@kipivo/client";
import { KnowledgeModeSchema, KnowledgeNoteInputSchema } from "@kipivo/protocol/domain";

export async function runKnowledge(
  api: CoreRpcClient["botKnowledge"],
  scope: { workspaceId: string; botId: string },
  command: string,
  projects: string[],
  target: () => string,
  flag: (name: string) => string | undefined,
  need: (name: string) => string,
  confirm: () => void,
  print: (result: unknown) => void,
) {
  const selection = () => ({ ...scope, projectId: target() });
  const search = () => ({
    ...scope,
    query: need("query"),
    mode: KnowledgeModeSchema.parse(flag("mode") ?? "hybrid"),
  });
  switch (command) {
    case "list":
    case "partners":
    case "shares":
      return print(await api[command](scope));
    case "graph":
      return print(await api.graph(selection()));
    case "search": {
      if (flag("id")) throw new Error("Use shared-search to search an accepted share");
      return print(
        await api.search({ ...search(), projectIds: projects.length ? projects : undefined }),
      );
    }
    case "shared-search": {
      if (projects.length) throw new Error("A shared search takes one --id and no --project");
      return print(await api.sharedSearch({ ...search(), id: need("id") }));
    }
    case "note": {
      confirm();
      const document = ["path", "line", "revision"].some((name) => flag(name) !== undefined)
        ? { path: need("path"), line: Number(need("line")), revision: need("revision") }
        : undefined;
      const note = KnowledgeNoteInputSchema.parse({
        kind: need("kind"),
        text: need("text"),
        taskId: flag("task"),
        document,
      });
      return print(await api.addNote({ ...selection(), note, confirm: true }));
    }
    case "forget": {
      confirm();
      return print(await api.forgetNote({ ...selection(), id: need("id"), confirm: true }));
    }
    case "share": {
      confirm();
      return print(
        await api.share({
          ...selection(),
          recipientId: need("recipient"),
          jobId: need("job"),
          revision: need("revision"),
          confirm: true,
        }),
      );
    }
    case "accept":
    case "revoke": {
      confirm();
      return print(await api[command]({ ...scope, id: need("id"), confirm: true }));
    }
    case "build":
    case "clear": {
      confirm();
      return print(await api[command]({ ...selection(), confirm: true }));
    }
    case "watch":
    case "unwatch": {
      confirm();
      return print(
        await api.autoRefresh({ ...selection(), enabled: command === "watch", confirm: true }),
      );
    }
    default:
      throw new Error(
        "Expected knowledge list, build, watch, unwatch, clear, search, graph, note, forget, partners, share, shares, accept, revoke or shared-search",
      );
  }
}
