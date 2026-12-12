import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { jobBoard, jobReport, type CoreRpcClient } from "@kipivo/client";
import {
  BotJobRevisionSchema,
  BotJobPlanSchema,
  BotJobActionSchema,
  BotJobInputSchema,
  type BotJob,
} from "@kipivo/protocol/domain";

export async function runBotJobs(
  client: CoreRpcClient,
  args: readonly string[],
  print: (result: unknown) => void,
) {
  const command = args[0];
  if (!command || args.includes("--help") || args.includes("-h"))
    return print([
      "bot jobs list|board --bot ID",
      "bot jobs report --bot ID --job ID",
      "bot jobs plan --bot ID --model PROFILE --title TEXT --done-when TEXT --confirm [--project ID] [--parallelism N] [--review-at ISO] [--thread ID] [--request-id UUID]",
      "bot jobs revise --bot ID --job ID --file remaining.json --confirm DIGEST",
      "bot jobs suggest --bot ID --model PROFILE --title TEXT --done-when TEXT --confirm [--request-id UUID]",
      "bot jobs create --bot ID --file goal.json [--thread ID]",
      "bot jobs show|pause|refresh --bot ID --job ID",
      "bot jobs evidence --bot ID --job ID --step ID",
      "bot jobs start|resume|cancel --bot ID --job ID --confirm DIGEST",
      "bot jobs retry --bot ID --job ID --step ID --confirm DIGEST",
      "bot jobs accept --bot ID --job ID --step ID --note TEXT --confirm DIGEST",
      "bot jobs complete --bot ID --job ID --note TEXT --confirm DIGEST",
      "Inspect bot jobs show before confirming. See docs/operations/bot-jobs.md for the manifest format.",
    ]);
  const flag = (name: string) => {
    const index = args.indexOf("--" + name);
    if (index < 0) return;
    const value = args[index + 1];
    if (!value || value.startsWith("--")) throw new Error("Missing value for --" + name);
    return value;
  };
  const need = (name: string) => {
    const value = flag(name);
    if (!value) throw new Error("Missing --" + name);
    return value;
  };
  const botId = need("bot");
  const workspaceId =
    flag("workspace") ?? (await client.bots.list({})).find((bot) => bot.id === botId)?.workspaceId;
  if (!workspaceId) throw new Error("Unknown Bot");
  const scope = { botId, workspaceId };
  const api = client.botJobs;
  const summary = (job: BotJob) => ({
    id: job.id,
    title: job.title,
    version: job.version,
    status: job.status,
    reviewAt: job.reviewAt,
    steps: job.steps.map(
      ({ id, kind, botId, status, runId, threadId, reason, check, merged, retryBlocked }) => ({
        id,
        kind,
        botId,
        status,
        runId,
        threadId,
        reason,
        check,
        merged,
        retryBlocked,
      }),
    ),
  });
  if (command === "board") return print({ lanes: jobBoard(await api.list(scope), Date.now()) });
  if (command === "plan") {
    if (!args.includes("--confirm"))
      throw new Error("Sending the goal to the owner's model requires --confirm");
    if (args.filter((arg) => arg === "--project").length > 1)
      throw new Error("Choose at most one --project");
    const request = BotJobPlanSchema.safeParse({
      ...scope,
      title: need("title"),
      doneWhen: need("done-when"),
      modelProfile: need("model"),
      projectId: flag("project"),
      threadId: flag("thread"),
      reviewAt: flag("review-at") ?? null,
      parallelism: Number(flag("parallelism") ?? 1),
      confirm: true,
      requestId: flag("request-id") ?? randomUUID(),
    });
    if (!request.success)
      throw new Error(
        "Invalid plan options. Check the title, criteria, review date and parallelism.",
      );
    return print(summary(await api.plan(request.data)));
  }
  if (command === "suggest") {
    if (!args.includes("--confirm"))
      throw new Error("Sending the goal to the owner's model requires --confirm");
    return print(
      await api.suggest({
        ...scope,
        title: need("title"),
        doneWhen: need("done-when"),
        modelProfile: need("model"),
        confirm: true,
        requestId: flag("request-id") ?? randomUUID(),
      }),
    );
  }
  if (command === "list") return print((await api.list(scope)).map(summary));
  function readSpec() {
    const file = need("file");
    const source = readFileSync(file, "utf8");
    if (source.length > 250_000) throw new Error("Job file too large");
    let spec;
    try {
      spec = JSON.parse(source);
    } catch {
      throw new Error("Invalid job JSON");
    }
    if (!spec || !Array.isArray(spec.steps)) throw new Error("Expected a JSON object with steps");
    return spec;
  }
  if (command === "create") {
    const spec = readSpec();
    const draft = BotJobInputSchema.safeParse({
      ...spec,
      ...scope,
      reviewAt: spec?.reviewAt ?? null,
      parallelism: spec?.parallelism ?? 2,
      threadId: flag("thread") ?? spec?.threadId,
    });
    if (!draft.success)
      throw new Error("Invalid job. Check title, doneWhen, parallelism and steps");
    return print(summary(await api.create(draft.data)));
  }
  const id = need("job");
  const job = await api.get({ ...scope, id });
  if (command === "show") return print(job);
  if (command === "report") return print(jobReport(job, Date.now()));
  if (command === "revise") {
    const confirmDigest = need("confirm");
    if (confirmDigest !== job.digest)
      throw new Error("Job changed. Inspect bot jobs show before confirming.");
    const spec = readSpec();
    if (Object.keys(spec).some((k) => !["steps", "reviewAt", "parallelism"].includes(k)))
      throw new Error("Only steps, reviewAt and parallelism can be revised");
    const change = BotJobRevisionSchema.safeParse({
      ...scope,
      id,
      version: job.version,
      confirmDigest,
      steps: spec.steps,
      reviewAt: "reviewAt" in spec ? spec.reviewAt : job.reviewAt,
      parallelism: spec.parallelism ?? job.parallelism,
    });
    if (!change.success)
      throw new Error("Invalid revision. Only include steps that have never started.");
    return print(summary(await api.revise(change.data)));
  }
  if (command === "evidence") {
    const step = job.steps.find((s) => s.id === need("step"));
    if (!step?.threadId || !step.turnId) throw new Error("No evidence");
    let before: string | undefined;
    for (;;) {
      const turns = await client.bots.history({
        botId: step.botId,
        workspaceId: step.workspaceId,
        threadId: step.threadId,
        before,
      });
      const turn = turns.find((t) => t.id === step.turnId);
      if (turn) return print(step.kind === "review" ? { answer: turn.answer } : turn.run);
      const next = turns[0]?.id;
      if (!next || next === before) throw new Error("Evidence unavailable");
      before = next;
    }
  }
  if (
    !command ||
    !["start", "pause", "resume", "refresh", "cancel", "retry", "accept", "complete"].includes(
      command,
    )
  )
    throw new Error(
      "Expected bot jobs list|board|report|plan|revise|suggest|create|show|evidence|start|pause|resume|refresh|cancel|retry|accept|complete",
    );
  const confirmDigest = ["pause", "refresh"].includes(command) ? undefined : need("confirm");
  if (confirmDigest && confirmDigest !== job.digest)
    throw new Error("Job changed. Inspect bot jobs show before confirming the new digest.");
  const input = BotJobActionSchema.parse({
    ...scope,
    id,
    version: job.version,
    action: command,
    confirmDigest,
    stepId: flag("step"),
    note: flag("note"),
  });
  return print(summary(await api.act(input)));
}
