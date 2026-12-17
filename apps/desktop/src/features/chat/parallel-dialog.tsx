import { useState, type ComponentType } from "react";
import {
  Columns2,
  ListTree,
  MessageSquare,
  Plus,
  Route,
  ShieldCheck,
  Sparkles,
  Trash2,
} from "@kipivo/ui/icons";
import { SettingsCard, SettingsSection, uiButton, uiField } from "@kipivo/ui";
import type { ProviderView, TaskPlan, WorkTarget } from "../../mygo.gen";
import { SettingsDialog } from "../settings/settings-dialog";
import { isAddressed } from "./conversation-address";
import { ParallelLimitsRow } from "./parallel-limits-row";
import { ParallelTargetCard } from "./parallel-target-card";
import type { StartRunInput } from "./types";

export type WorkProps = {
  providers: ProviderView[];
  draftText: string;
  nextBudget?: number;
  setNextBudget: (value?: number) => void;
  runWork: (
    prompt: string,
    options: Pick<StartRunInput, "work" | "tokenLimit">,
  ) => Promise<boolean>;
};

const descriptions = {
  compare: ["并行对比", "分别请求所选模型，在当前对话中按顺序显示全部回答。"],
  synthesize: ["对比并综合", "各模型的回答将交给主模型再综合一次。"],
  plan: ["执行计划", "运行已保存的未完成步骤。后续步骤只收到声明依赖的本次结果。已完成步骤跳过。"],
  route: ["自动选模", "简短翻译、提取、改写和摘要使用轻量模型，其他任务交给主模型。只调用一次。"],
  assist: ["辅助检查", "主模型回答的同时，辅助模型独立列出行动建议和风险。"],
  chat: [
    "常规对话",
    "返回输入框发送，保留原有会话和权限。下一次发送、工具续调和 Bot 委派共享预算。切换会话后清除。",
  ],
} as const;

type Mode = keyof typeof descriptions;

const modeIcons: Record<Mode, ComponentType<{ size?: number; className?: string }>> = {
  compare: Columns2,
  synthesize: Sparkles,
  plan: ListTree,
  route: Route,
  assist: ShieldCheck,
  chat: MessageSquare,
};

export function ParallelDialog({
  primary,
  plan,
  providers,
  draftText,
  runWork,
  nextBudget,
  setNextBudget,
  close,
}: WorkProps & { primary: WorkTarget; plan?: TaskPlan; close: () => void }) {
  const [mode, setMode] = useState<Mode>(
    isAddressed(draftText) || draftText.trimStart().startsWith("/") ? "chat" : "compare",
  );
  const [prompt, setPrompt] = useState(draftText);
  const [limit, setLimit] = useState(String(nextBudget ?? ""));
  const [failed, setFailed] = useState(false);
  const blank = { providerId: primary.providerId, modelId: "" };
  const [targets, setTargets] = useState<WorkTarget[]>([primary, blank]);
  const [planUsesLight, setPlanUsesLight] = useState(false);
  const [sending, setSending] = useState(false);

  const isPlan = mode === "plan";
  const ordinary = mode === "chat";
  const min = isPlan || ordinary ? 1 : 2;
  const max = ordinary ? 1 : mode === "compare" || mode === "synthesize" ? 4 : 2;
  const visibleCount = isPlan ? (planUsesLight ? 2 : 1) : Math.min(targets.length, max);
  const selected = targets.slice(0, visibleCount).map((t) => ({ ...t, modelId: t.modelId.trim() }));
  const question = prompt.trim() || (isPlan ? (plan?.goal ?? "") : "");
  const available = providers.filter((p) => p.hasCredential && !p.builtIn);
  const primaryUnavailable = !ordinary && !available.some((p) => p.id === primary.providerId);
  const invalid = selected.some((t) => !t.modelId || !available.some((p) => p.id === t.providerId));
  const duplicate =
    new Set(selected.map((t) => JSON.stringify([t.providerId, t.modelId]))).size !==
    selected.length;
  const addressed = !ordinary && (isAddressed(question) || question.startsWith("/"));
  const partialPrice =
    !ordinary && selected.some((t) => (t.inputPrice == null) !== (t.outputPrice == null));
  const invalidPrice =
    !ordinary &&
    selected.some((t) =>
      [t.inputPrice, t.outputPrice].some(
        (v) => v != null && (!Number.isFinite(v) || v < 0 || v > 1000000),
      ),
    );
  const trimmedLimit = limit.trim();
  const parsedLimit = trimmedLimit ? Number(trimmedLimit) : undefined;
  const invalidLimit =
    trimmedLimit !== "" &&
    (parsedLimit === undefined ||
      !Number.isInteger(parsedLimit) ||
      parsedLimit < 1 ||
      parsedLimit > 100000000);
  const missing = isPlan && !plan?.steps.some((s) => !s.done);
  const ready =
    !invalidLimit &&
    (ordinary ||
      (!invalid &&
        !duplicate &&
        !partialPrice &&
        !invalidPrice &&
        !!question &&
        !missing &&
        !addressed &&
        selected.length >= min));

  const alertMessage = failed
    ? "发送未确认，已保留本次设置。请核对模型配置或重试。"
    : invalidLimit
      ? "Token 总预算需为 1 至 100000000 的整数。"
      : primaryUnavailable
        ? "当前使用的是离线演示模型，请先切换到已配置的外部模型服务。"
        : partialPrice
          ? "请同时填写输入和输出单价，免费项填 0。"
          : invalidPrice
            ? "单价需在 0 至 1000000 之间。"
            : missing
              ? "请先在「目标与计划」保存待执行步骤。"
              : addressed
                ? "请在原输入框发送会话地址和技能指令。"
                : duplicate && !invalid
                  ? "请选择不同模型。"
                  : "";

  return (
    <SettingsDialog title="并行任务" close={close} wide>
      <form
        className="space-y-5 text-xs"
        onSubmit={(e) => {
          e.preventDefault();
          if (!ready || sending) return;
          const tokenLimit = parsedLimit;
          if (ordinary) {
            setNextBudget(tokenLimit);
            close();
            return;
          }
          setFailed(false);
          setSending(true);
          const work = {
            mode,
            targets: selected,
            ...(isPlan ? { planRevision: plan?.revision, planAnchor: plan?.anchor } : {}),
          };
          void runWork(question, { work, tokenLimit }).then((accepted) => {
            if (accepted) close();
            else {
              setSending(false);
              setFailed(true);
            }
          });
        }}
      >
        <section className="space-y-2.5">
          <div className="grid grid-cols-2 gap-1.5 rounded-xl border border-line bg-canvas p-1 sm:grid-cols-3">
            {(Object.keys(descriptions) as Mode[]).map((k) => {
              const Icon = modeIcons[k];
              const active = k === mode;
              return (
                <button
                  key={k}
                  type="button"
                  aria-pressed={active}
                  onClick={() => {
                    setMode(k);
                    if (targets.length === 1 && k !== "plan" && k !== "chat") {
                      setTargets([...targets, blank]);
                    }
                  }}
                  className={`flex items-center justify-center gap-1.5 rounded-lg px-2.5 py-2 font-medium transition-colors ${
                    active
                      ? "bg-surface text-ink shadow-picker"
                      : "text-secondary hover:bg-hover hover:text-ink"
                  }`}
                >
                  <Icon size={14} className={active ? "text-brand" : "text-secondary"} />
                  <span>{descriptions[k][0]}</span>
                </button>
              );
            })}
          </div>
          <p className="leading-relaxed text-secondary">{descriptions[mode][1]}</p>
        </section>

        {isPlan && !missing && plan && (
          <SettingsSection title="已保存计划">
            <div className="space-y-1.5 rounded-xl border border-line bg-canvas px-4 py-3">
              <div className="flex items-center justify-between gap-2">
                <strong className="font-medium text-ink">{plan.goal}</strong>
                <span className="rounded-full border border-line bg-surface px-2 py-0.5 text-[10px] text-secondary">
                  版本 {plan.revision}
                </span>
              </div>
              <ol className="space-y-1 pt-1">
                {plan.steps.map((s, i) => (
                  <li
                    key={s.id ?? i}
                    className={`flex items-baseline gap-1.5 ${s.done ? "text-secondary line-through" : "text-ink"}`}
                  >
                    <span className="text-secondary tabular-nums">{i + 1}.</span>
                    <span className="min-w-0 flex-1">{s.text}</span>
                    {s.dependsOn?.length ? (
                      <span className="shrink-0 rounded bg-surface px-1.5 py-0.5 text-[10px] text-secondary">
                        依赖 {s.dependsOn.join("、")}
                      </span>
                    ) : null}
                  </li>
                ))}
              </ol>
            </div>
          </SettingsSection>
        )}

        {!ordinary && (
          <section className="space-y-2">
            <label
              htmlFor="parallel-task-prompt"
              className="block text-xs font-medium text-secondary"
            >
              任务内容
            </label>
            <textarea
              id="parallel-task-prompt"
              aria-label="本次任务"
              className={uiField + " w-full resize-y py-2 text-sm"}
              rows={3}
              placeholder={isPlan ? "可选补充要求，留空使用计划目标" : "输入本次任务"}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
            />
          </section>
        )}

        {!ordinary && (
          <SettingsSection
            title="参与模型"
            action={
              <div className="flex items-center gap-1.5">
                {selected.length < max && (
                  <button
                    className={uiButton.secondary}
                    type="button"
                    onClick={() => {
                      if (isPlan) {
                        setPlanUsesLight(true);
                        if (targets.length < 2) setTargets([...targets, blank]);
                        return;
                      }
                      setTargets([...selected, blank]);
                    }}
                  >
                    <Plus size={13} />
                    添加模型
                  </button>
                )}
                {selected.length > min && (
                  <button
                    type="button"
                    className={uiButton.secondary}
                    onClick={() => {
                      if (isPlan) {
                        setPlanUsesLight(false);
                        return;
                      }
                      setTargets(selected.slice(0, -1));
                    }}
                  >
                    <Trash2 size={13} />
                    移除最后一个
                  </button>
                )}
              </div>
            }
          >
            <SettingsCard>
              {selected.map((_, i) => (
                <ParallelTargetCard
                  key={i}
                  index={i}
                  target={targets[i]!}
                  mode={mode}
                  providers={available}
                  change={(value) => setTargets(targets.map((t, j) => (i === j ? value : t)))}
                />
              ))}
            </SettingsCard>
          </SettingsSection>
        )}

        <SettingsSection title="预算与并发">
          <SettingsCard>
            <div className="flex flex-wrap items-center justify-between gap-4 px-4 py-3">
              <div className="min-w-0">
                <label htmlFor="parallel-token-budget" className="font-medium text-ink">
                  {isPlan ? "任务 Token 总预算（含续跑）" : "本次 Token 总预算"}
                </label>
                <p className="mt-0.5 text-[11px] text-secondary">
                  {isPlan
                    ? "设置预算后，自动输出按剩余额度分配，并为续跑预留一份。实际用量以服务商为准。"
                    : "设置预算后，自动输出会按剩余额度分配。实际用量以服务商为准。"}
                </p>
              </div>
              <input
                id="parallel-token-budget"
                className={uiField + " w-40 shrink-0"}
                type="number"
                placeholder="不限"
                min={1}
                max={100000000}
                step={1}
                value={limit}
                onChange={(e) => setLimit(e.target.value)}
              />
            </div>
            <ParallelLimitsRow />
          </SettingsCard>
        </SettingsSection>

        {!ordinary && (
          <p className="text-[11px] leading-relaxed text-secondary">
            仅发送本次任务及所选计划，不附带历史、记忆、附件或工具。结果会保存至当前会话。
            {isPlan &&
              "纯文本结果逐步保存在本机，删除对话时一并删除。续跑会复用已保存的结果，手动勾选的步骤不提供结果。"}
          </p>
        )}

        {alertMessage && (
          <div role="alert" className="rounded-xl bg-hover px-3.5 py-2.5 text-xs text-accent">
            {alertMessage}
          </div>
        )}

        <div className="flex items-center justify-end gap-2 pt-1">
          <button type="button" className={uiButton.secondary} onClick={close}>
            取消
          </button>
          <button className={uiButton.primary} disabled={!ready || sending} type="submit">
            {ordinary ? "应用至下一次发送" : "确认并执行"}
          </button>
        </div>
      </form>
    </SettingsDialog>
  );
}
