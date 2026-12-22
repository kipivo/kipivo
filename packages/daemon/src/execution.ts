import { realpath, stat } from "node:fs/promises";
import { basename, isAbsolute, toNamespacedPath } from "node:path";
import { localModels, openReadOnlyChat, type Profile } from "@kipivo/agent/local";
import type { Outcome, TaskPorts } from "@kipivo/core";
import { maxAnswer } from "@kipivo/protocol/tasks";

async function identify(path: string) {
  const canonical = await realpath(path);
  // Rust's canonical Windows picker returns a verbatim path.
  if (!isAbsolute(path) || (canonical !== path && toNamespacedPath(canonical) !== path))
    throw new Error("Project unavailable");
  const info = await stat(canonical, { bigint: true });
  if (!info.isDirectory()) throw new Error("Project unavailable");
  return info.dev + "/" + info.ino + "/" + info.birthtimeNs;
}

export function execution(profile: Profile): Pick<TaskPorts, "prepare" | "run"> {
  return {
    async prepare(input) {
      const identity = await identify(input.project).catch(() => null);
      if (!identity) return { error: "project" };
      const models = await localModels(profile).catch(() => []);
      const connection = models.find((model) => model.id === input.provider);
      if (!connection) return { error: "model" };
      return {
        identity,
        model: connection.name,
        project: basename(input.project) || input.project,
      };
    },
    run(job, progress) {
      let session: Awaited<ReturnType<typeof openReadOnlyChat>> | undefined;
      let stopped = false;
      let answer = "";
      let limit = false;
      function abort() {
        stopped = true;
        session?.abort();
      }
      async function perform(): Promise<Outcome> {
        const identity = await identify(job.root).catch(() => null);
        if (!identity || identity !== job.identity) return { error: "project" };
        session = await openReadOnlyChat(
          { profile, id: job.provider, project: job.root },
          (event) => {
            if (stopped) return;
            if (event.type === "message" || event.type === "replace") answer = event.text;
            if (event.type === "delta") answer += event.text;
            if (answer.length > maxAnswer) {
              limit = true;
              abort();
            }
            if (event.type === "working" || event.type === "compacting") progress(event.type);
            if (event.type === "step") {
              const visible =
                event.kind === "read" || event.kind === "list" ? event.kind : "working";
              progress(event.status === "running" ? visible : "working");
            }
          },
        ).catch(() => undefined);
        if (!session) return { error: "model" };
        if (stopped) return { error: "timeout" };
        const failure = await session.prompt(job.goal);
        if (limit || failure === "KIPIVO_LIMIT") return { error: "limit" };
        if (stopped) return { error: "timeout" };
        return failure ? { error: "request" } : { answer };
      }
      const timer = setTimeout(abort, 10 * 60_000);
      return { abort, result: perform().finally(() => clearTimeout(timer)) };
    },
  };
}
