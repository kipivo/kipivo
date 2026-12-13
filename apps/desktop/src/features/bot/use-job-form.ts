import { editableJobStep, type CoreRpcClient } from "@kipivo/client";
import { useTranslations } from "@kipivo/i18n/desktop";
import type {
  Bot,
  BotJob,
  BotJobInput,
  WorkflowInput,
  BotJobPlan,
  BotJobStepInput,
} from "@kipivo/protocol/domain";
import { useState } from "react";
import { assignWorkers, splitJobDraft } from "../../lib/bot-job-draft";

import { scopeOf as scope } from "./bot-panel";
import { destinations } from "./job-destinations";

export function useJobForm({
  template,
  rpc,
  bot,
  bots,
  threadId,
  save,
  plan,
  editing,
  busy,
  cancel,
}: {
  rpc: CoreRpcClient;
  bot: Bot;
  bots: Bot[];
  threadId?: string;
  save: (draft: BotJobInput) => void;
  template?: WorkflowInput;
  plan?: (request: BotJobPlan) => void;
  editing?: BotJob;
  busy: boolean;
  cancel: () => void;
}) {
  const t = useTranslations();
  const locked = editing?.steps.filter((s) => !editableJobStep(s)) ?? [];
  const [title, setTitle] = useState(editing?.title ?? template?.title ?? "");
  const [doneWhen, setDone] = useState(editing?.doneWhen ?? template?.doneWhen ?? "");
  const [reviewChanged, setReviewChanged] = useState(false);
  const [review, setReview] = useState(() => {
    if (!editing?.reviewAt) return "";
    const d = new Date(editing.reviewAt);
    return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  });
  const [parallelism, setParallelism] = useState(
    editing?.parallelism ?? template?.parallelism ?? 2,
  );
  const [planFolder, setPlanFolder] = useState("");
  const [reviewing, setReviewing] = useState(false);
  const [lines, setLines] = useState("");
  const [suggesting, setSuggesting] = useState(false);
  const [confirm, setConfirm] = useState<"plan" | "suggest">();
  const [suggestError, setSuggestError] = useState(false);
  async function suggest() {
    setSuggesting(true);
    setSuggestError(false);
    try {
      const proposal = await rpc.botJobs.suggest({
        ...scope(bot),
        title,
        doneWhen,
        modelProfile: bot.modelProfile,
        confirm: true,
        requestId: crypto.randomUUID(),
      });
      setSteps(proposal.steps);
      setConfirm(undefined);
    } catch {
      setSuggestError(true);
    } finally {
      setSuggesting(false);
    }
  }
  const [serial, setSerial] = useState(true);
  const [steps, setSteps] = useState<BotJobStepInput[]>(
    () =>
      template?.steps ??
      editing?.steps
        .filter(editableJobStep)
        .map(({ id, kind, botId, projectId, prompt, dependsOn, includeChecks }) => ({
          includeChecks,
          id,
          kind,
          botId,
          projectId,
          prompt,
          dependsOn,
        })) ??
      [],
  );
  const preview = splitJobDraft(lines, bot, serial);
  const [workerIds, workers] = useState<string[]>([]);
  const [reviewer, setReviewer] = useState(bot.id);
  const targets = bots.flatMap((b) =>
    destinations(b).map((f) => ({
      key: JSON.stringify([b.id, f.id]),
      name: b.name + " · " + f.rootPath,
      botId: b.id,
      projectId: f.id,
    })),
  );
  const assigned = assignWorkers(
    lines,
    targets
      .filter((t) => workerIds.includes(t.key))
      .map(({ botId, projectId }) => ({ botId, projectId })),
    reviewer,
    t("assistant.ops.reviewPrompt"),
  );
  function patch(id: string, fields: Partial<BotJobStepInput>) {
    setSteps((prev) => prev.map((step) => (step.id === id ? { ...step, ...fields } : step)));
  }
  return {
    steps,
    busy,
    suggesting,
    editing,
    template,
    reviewing,
    setReviewing,
    save,
    bot,
    threadId,
    title,
    doneWhen,
    reviewChanged,
    review,
    parallelism,
    t,
    setTitle,
    setDone,
    setReview,
    setReviewChanged,
    setParallelism,
    locked,
    setSteps,
    serial,
    cancel,
    planning: {
      t,
      lines,
      setLines,
      serial,
      setSerial,
      preview,
      setSteps,
      targets,
      workerIds,
      workers,
      reviewer,
      setReviewer,
      bots,
      assigned,
      plan,
      title,
      doneWhen,
      setConfirm,
      confirm,
      bot,
      planFolder,
      setPlanFolder,
      suggest,
      threadId,
      parallelism,
      review,
      suggestError,
    },
    stepEditor: { steps, t, bots, patch, setSteps, locked, editing },
  };
}
export type JobFormState = ReturnType<typeof useJobForm>;
