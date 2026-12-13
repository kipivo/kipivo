import { randomUUID } from "node:crypto";
import path from "node:path";
import type { CoreRpcClient } from "@kipivo/client";
import { BotAccessSchema, BotEnvironmentSchema } from "@kipivo/protocol/domain";

export async function runBots(
  client: CoreRpcClient,
  args: readonly string[],
  remote: boolean,
  print: (value: unknown) => void,
) {
  const sub = args[0];
  const flag = (name: string) => {
    const index = args.indexOf("--" + name);
    if (index < 0) return undefined;
    const value = args[index + 1];
    if (value === undefined || value.startsWith("--"))
      throw new Error("Missing value for --" + name);
    return value;
  };
  const required = (name: string) => {
    const value = flag(name);
    if (!value) throw new Error("Missing --" + name);
    return value;
  };
  const workspaceId = remote ? required("workspace") : flag("workspace");
  if (!sub || sub === "list") return print(await client.bots.list({ workspaceId }));
  if (sub === "jobs") {
    if (remote) throw new Error("Manage jobs on the host");
    const { runBotJobs } = await import("./bot-jobs.js");
    return runBotJobs(client, args.slice(1), print);
  }
  if (sub === "plans") {
    if (remote) throw new Error("Manage plans on the host");
    const { runBotPlans } = await import("./bot-plans.js");
    return runBotPlans(client, args.slice(1), print);
  }
  const settings = () => {
    const env = flag("environment");
    return {
      avatar: flag("avatar"),
      instructions: flag("instructions"),
      modelProfile: flag("model"),
      skills: flag("skills")
        ?.split(",")
        .map((name) => name.trim())
        .filter(Boolean),
      environment: env === undefined ? undefined : BotEnvironmentSchema.parse(env),
    };
  };
  const templates = async () => {
    if (remote) throw new Error("Manage templates on the host");
    return client.botLibrary.templates({ language: flag("language") === "zh" ? "zh" : "en" });
  };
  if (sub === "templates") return print(await templates());
  if (sub === "create") {
    if (workspaceId || flag("project"))
      throw new Error("A Bot owns its workspace. Use bot bind after creation.");
    const id = flag("template");
    const template = id ? (await templates()).find((t) => t.id === id) : undefined;
    if (id && !template) throw new Error("Unknown Bot template");
    const custom = settings();
    return print(
      await client.bots.create({
        ...custom,
        name: flag("name") ?? template?.name ?? required("name"),
        avatar: custom.avatar ?? template?.avatar,
        instructions: custom.instructions ?? template?.instructions,
      }),
    );
  }
  if (sub === "sandbox") {
    if (remote) throw new Error("Check Bot sandboxes on the host");
    const { runBotSandbox } = await import("./bot-sandbox.js");
    return runBotSandbox(args.slice(1), print);
  }
  const botId = required("bot");
  const ws =
    workspaceId ?? (await client.bots.list({})).find((bot) => bot.id === botId)?.workspaceId;
  if (!ws) throw new Error("Unknown Bot");
  const scope = { workspaceId: ws, botId };
  if (sub === "assistant" || sub === "signal") {
    if (remote) throw new Error("Manage assistant on the host");
    if (sub === "signal")
      return print(
        await client.assistant.post({
          ...scope,
          source: required("source"),
          nonce: required("nonce"),
          summary: required("summary"),
          goalId: flag("goal"),
        }),
      );
    return print(
      await (args.includes("--scan")
        ? client.assistant.scan(scope)
        : client.assistant.report(scope)),
    );
  }
  if (sub === "brief") {
    const since = flag("since");
    if (since && !Number.isFinite(Date.parse(since))) throw Error("Invalid --since timestamp");
    const from = since ? Date.parse(since) : Date.now() - 86400000;
    const before = flag("before");
    return print(
      await client.bots.brief({ ...scope, since: new Date(from).toISOString(), before }),
    );
  }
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
  if (["usage", "summary", "follow-ups", "guides"].includes(sub)) {
    if (remote) throw new Error("Manage this Bot on the host");
    const api = client.botStudio;
    if (sub === "summary")
      return print(
        await api.summary({
          ...scope,
          threadId: required("thread"),
          projectIds: projects,
          query: flag("search"),
        }),
      );
    if (sub === "follow-ups") return print(await api.followUps(scope));
    if (sub === "usage") {
      if (args[1] !== "configure") return print(await api.usage(scope));
      if (!args.includes("--confirm")) throw new Error("Review your budget and pass --confirm");
      const { policy, profileRevision } = await api.usage(scope);
      const profile = flag("profile"),
        light = flag("light");
      const limit = (key: string, fallback: number | null) =>
        flag(key) === undefined ? fallback : flag(key) === "off" ? null : Number(flag(key));
      if (!profile && (flag("input-rate") || flag("output-rate")))
        throw new Error("Specify --profile for both rates");
      const rates = profile
        ? [
            ...policy.rates.filter((r) => r.profile !== profile),
            {
              profile,
              input: Number(required("input-rate")),
              output: Number(required("output-rate")),
            },
          ]
        : policy.rates;
      return print(
        await api.configure({
          profileRevision,
          ...scope,
          confirm: true,
          policy: {
            ...policy,
            dailyTokens: limit("tokens", policy.dailyTokens),
            dailyUsd: limit("usd", policy.dailyUsd),
            rates,
            lightProfile: light === "off" ? null : (light ?? policy.lightProfile),
          },
        }),
      );
    }
    if (args[1] === "list") return print(await api.guides(scope));
    if (args[1] === "draft")
      return print({
        body: await api.guideDraft({ ...scope, projectId: target(), runId: required("run") }),
      });
    if (!args.includes("--confirm")) throw new Error("Review the project skill and pass --confirm");
    const id = flag("id");
    if (args[1] === "remove")
      return print(
        await api.removeGuide({
          ...scope,
          id: required("id"),
          version: Number(required("version")),
          confirm: true,
        }),
      );
    if (args[1] !== "save") throw new Error("Choose list, draft, save or remove");
    return print(
      await api.saveGuide({
        ...scope,
        sourceRunId: required("run"),
        projectId: target(),
        title: required("title"),
        body: required("text"),
        enabled: args.includes("--enabled"),
        confirm: true,
        edit: id ? { id, version: Number(required("version")) } : undefined,
      }),
    );
  }
  if (sub === "review") {
    if (remote) throw new Error("Review Bot activity on the host");
    return print(
      await client.botLibrary.review({
        ...scope,
        projectId: projects.length ? target() : undefined,
      }),
    );
  }
  if (sub === "skills") {
    if (remote) throw new Error("Manage Bot skills on the host");
    const bot = (await client.bots.list({ workspaceId: ws })).find((item) => item.id === botId);
    if (!bot) throw new Error("Unknown Bot");
    if (!args[1] || args[1] === "list" || args[1].startsWith("--")) {
      const skills = await client.skills.list();
      return print({
        selected: bot.skills,
        available: skills.map(({ name, description, scope }) => ({ name, description, scope })),
      });
    }
    if (args[1] !== "enable" && args[1] !== "disable")
      throw new Error("Choose list, enable or disable");
    const name = required("name");
    const skills = new Set(bot.skills);
    if (args[1] === "enable") skills.add(name);
    else skills.delete(name);
    const updated = await client.bots.update({
      ...scope,
      skills: [...skills],
      expectedSkills: bot.skills,
    });
    return print({ selected: updated.skills });
  }
  if (sub === "lessons") {
    if (remote) throw new Error("Manage Bot lessons on the host");
    if (args.includes("--global") || (projects.length && args[1] !== "list"))
      throw new Error("Lessons are scoped to their run's folder");
    switch (args[1]) {
      case "list":
        return print(
          await client.botLibrary.lessonRuns({
            ...scope,
            projectId: projects.length ? target() : undefined,
          }),
        );
      case "preview":
        return print(await client.botLibrary.lessonDraft({ ...scope, runId: required("run") }));
      case "save": {
        if (!args.includes("--confirm")) throw new Error("Review the draft and pass --confirm");
        return print(
          await client.botLibrary.saveLesson({
            ...scope,
            runId: required("run"),
            digest: required("digest"),
            confirm: true,
            text: required("text"),
            key: flag("key"),
          }),
        );
      }
      default:
        throw new Error("Choose list, preview or save");
    }
  }
  if (sub === "knowledge" || sub === "automations" || sub === "mcp") {
    if (remote) throw new Error("Manage Bot tools on the host");
    const { runBotTools } = await import("./bot-tools.js");
    return runBotTools(client, scope, args, projects, target, flag, required, print);
  }
  if (
    ["thread", "copy", "disable", "enable", "delete", "memory"].includes(sub) ||
    (sub === "threads" && (flag("search") || args.includes("--archived")))
  ) {
    if (remote) throw new Error("Manage Bot data on the host");
    const { runBotLibrary } = await import("./bot-library.js");
    return runBotLibrary(client, scope, args, flag, required, print);
  }
  switch (sub) {
    case "update":
      return print(await client.bots.update({ ...scope, name: flag("name"), ...settings() }));
    case "bind":
      return print(
        await client.bots.bindFolder({
          ...scope,
          rootPath: path.resolve(required("root")),
          name: flag("name"),
          access: BotAccessSchema.parse(flag("access") ?? "read"),
        }),
      );
    case "access":
      return print(
        await client.bots.access({
          ...scope,
          projectId: target(),
          access: BotAccessSchema.parse(required("access")),
        }),
      );
    case "unbind":
      return print(await client.bots.unbind({ ...scope, projectId: target() }));
    case "threads":
      return print(await client.bots.threads(scope));
    case "history":
      return print(
        await client.bots.history({
          ...scope,
          threadId: required("thread"),
          before: flag("before"),
        }),
      );
    case "remember": {
      const memory = flag("memory");
      if (memory === undefined) throw new Error("Missing --memory");
      return print(await client.bots.remember({ ...scope, memory }));
    }
    case "ask": {
      const autoRoute = args.includes("--auto-route");
      const modelProfile = flag("model");
      if ((autoRoute || modelProfile) && remote) throw new Error("Configure routing on the host");
      if (autoRoute && modelProfile) throw new Error("Choose --model or --auto-route");
      const none = args.includes("--no-projects");
      const smartSearch = args.includes("--smart-search");
      if (smartSearch && (args.includes("--no-smart-search") || none || flag("search")))
        throw new Error("Choose one search mode");
      if (none && projects.length) throw new Error("Choose --project or --no-projects");
      return print(
        await client.bots.ask({
          ...scope,
          threadId: flag("thread"),
          question: required("message"),
          autoRoute,
          modelProfile,
          search: flag("search"),
          smartSearch,
          projectIds: none || projects.length ? projects : undefined,
          requestId: flag("request-id") ?? randomUUID(),
        }),
      );
    }
    case "run": {
      if (!args.includes("--confirm"))
        throw new Error("Review the task and pass --confirm to execute");
      return print(
        await client.bots.execute({
          ...scope,
          projectId: target(),
          turnId: required("turn"),
          environment: settings().environment,
          modelProfile: flag("model"),
          prompt: required("prompt"),
          confirm: true,
        }),
      );
    }
    default:
      throw new Error("Unknown bot command");
  }
}
