import type { CoreRpcClient } from "@kipivo/client";
import type { BotCommand } from "./bot-command.js";
type Studio = CoreRpcClient["botStudio"];
export async function runStudio(api: Studio, ctx: BotCommand) {
  const { scope, required, flag, projects, print, args } = ctx;
  const sub = args[0];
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

  if (sub === "usage") return runUsage(api, ctx);
  return runGuides(api, ctx);
}
async function runUsage(api: Studio, { args, print, scope, flag, required }: BotCommand) {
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
async function runGuides(api: Studio, { args, print, scope, flag, required, target }: BotCommand) {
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
