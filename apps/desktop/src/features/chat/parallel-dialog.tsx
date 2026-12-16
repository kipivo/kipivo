import { useEffect, useState, type ComponentType } from "react";
import {
  ChevronDown,
  Columns2,
  ListTree,
  MessageSquare,
  Plus,
  Route,
  ShieldCheck,
  Sparkles,
  Trash2,
} from "lucide-react";
import {
  Chat,
  Providers,
  type Limits,
  type ProviderView,
  type TaskPlan,
  type WorkTarget,
} from "../../mygo.gen";
import { SettingsDialog } from "../settings/settings-dialog";
import { isAddressed } from "./conversation-address";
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

const field =
  "min-w-0 rounded-lg border border-line bg-canvas px-2.5 py-1.5 text-xs text-ink outline-none transition-colors focus:border-ink/40 disabled:opacity-60";
const secondaryButton =
  "inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface px-3 py-1.5 text-xs font-medium text-ink transition-colors hover:bg-hover disabled:opacity-50";

function TargetCard({
  target,
  index,
  mode,
  providers,
  change,
}: {
  target: WorkTarget;
  index: number;
  mode: Mode;
  providers: ProviderView[];
  change: (t: WorkTarget) => void;
}) {
  const [catalog, setCatalog] = useState<string[]>([]);
  const [pricingOpen, setPricingOpen] = useState(
    target.inputPrice != null || target.outputPrice != null,
  );

  useEffect(() => {
    if (!index) return;
    let current = true;
    Providers.listModels(target.providerId).then(
      (rows) => {
        if (current) setCatalog(rows ?? []);
      },
      () => {
        if (current) setCatalog([]);
      },
    );
    return () => {
      current = false;
    };
  }, [index, target.providerId]);

  const name =
    index === 0
      ? "主模型"
      : mode === "route" || mode === "plan"
        ? "轻量模型"
        : mode === "assist"
          ? "辅助模型"
          : "模型 " + (index + 1);

  return (
    <div className="space-y-2.5 px-4 py-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="font-medium text-ink">{name}</span>
          {index === 0 && (
            <span className="rounded-full border border-line bg-canvas px-2 py-0.5 text-[10px] text-secondary">
              当前会话默认
            </span>
          )}
        </div>
        <button
          type="button"
          aria-expanded={pricingOpen}
          onClick={() => setPricingOpen((open) => !open)}
          className="inline-flex items-center gap-1 text-[11px] text-secondary transition-colors hover:text-ink"
        >
          估算费用 · 可选
          <ChevronDown
            size={13}
            className={`transition-transform ${pricingOpen ? "rotate-180" : ""}`}
          />
        </button>
      </div>

      <div className="grid grid-cols-1 gap-2 sm:grid-cols-[2fr_3fr]">
        <select
          className={field}
          aria-label={name + "服务商"}
          value={target.providerId}
          disabled={!index}
          onChange={(e) => {
            setCatalog([]);
            change({ providerId: e.target.value, modelId: "" });
          }}
        >
          {providers.map((p) => (
            <option key={p.id} value={p.id}>
              {p.displayName}
            </option>
          ))}
        </select>
        <input
          className={field}
          placeholder="选择或输入模型 ID"
          aria-label={name + " ID"}
          list={"choices-" + index}
          readOnly={!index}
          value={target.modelId}
          onChange={(e) => change({ ...target, modelId: e.target.value })}
        />
        <datalist id={"choices-" + index}>
          {catalog.map((id) => (
            <option key={id} value={id}>
              {id}
            </option>
          ))}
        </datalist>
      </div>

      {pricingOpen && (
        <div className="grid grid-cols-2 gap-2.5 rounded-lg bg-canvas p-2.5 text-[11px] text-secondary">
          {(["inputPrice", "outputPrice"] as const).map((k, i) => (
            <label key={k} className="grid gap-1">
              <span>{i ? "输出" : "输入"}美元 / 百万 Token</span>
              <input
                type="number"
                className={field + " bg-surface"}
                min={0}
                max={1000000}
                step="any"
                placeholder="不估算"
                value={target[k] ?? ""}
                onChange={(e) =>
                  change({ ...target, [k]: e.target.value ? Number(e.target.value) : undefined })
                }
              />
            </label>
          ))}
        </div>
      )}
    </div>
  );
}

function SlotsRow() {
  const [limits, setLimits] = useState<Limits>();
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");

  useEffect(() => {
    let active = true;
    Chat.modelLimits().then(
      (v) => {
        if (active) setLimits(v);
      },
      () => {},
    );
    return () => {
      active = false;
    };
  }, []);

  if (!limits) return null;

  const valid =
    limits.global <= 32 &&
    limits.global >= limits.provider &&
    limits.provider >= limits.model &&
    limits.model >= 1 &&
    Object.values(limits).every(Number.isInteger);

  return (
    <div className="px-4 py-3">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center justify-between gap-2 text-left"
      >
        <div className="min-w-0">
          <p className="font-medium text-ink">
            工作区并发上限 · {limits.global} / {limits.provider} / {limits.model}
          </p>
          <p className="mt-0.5 text-[11px] text-secondary">总计 / 单服务商 / 单模型最大并发数</p>
        </div>
        <ChevronDown
          size={14}
          className={`shrink-0 text-secondary transition-transform ${open ? "rotate-180" : ""}`}
        />
      </button>

      {open && (
        <div className="mt-3 space-y-2.5 border-t border-line pt-3">
          <div className="grid grid-cols-3 gap-2">
            {(["global", "provider", "model"] as const).map((key, i) => (
              <label className="grid gap-1 text-[11px] text-secondary" key={key}>
                <span>{["总计", "单服务商", "单模型"][i]}</span>
                <input
                  className={field}
                  type="number"
                  min={1}
                  max={32}
                  value={limits[key]}
                  onChange={(e) => {
                    setLimits({ ...limits, [key]: Number(e.target.value) });
                    setNote("");
                  }}
                />
              </label>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              disabled={!valid}
              className={secondaryButton}
              onClick={() =>
                void Chat.setModelLimits(limits).then(
                  () => setNote("已应用至当前工作区，重新打开后恢复默认值"),
                  () => setNote("无法调整上限"),
                )
              }
            >
              应用上限
            </button>
            <span className={`text-[11px] ${valid ? "text-secondary" : "text-accent"}`}>
              {valid ? note : "总计 ≥ 单服务商 ≥ 单模型，最多 32 路"}
            </span>
          </div>
        </div>
      )}
    </div>
  );
}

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
          <section className="space-y-2">
            <h3 className="text-xs font-medium text-secondary">已保存计划</h3>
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
                    <span className="tabular-nums text-secondary">{i + 1}.</span>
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
          </section>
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
              className={field + " w-full resize-y px-3 py-2 text-sm"}
              rows={3}
              placeholder={isPlan ? "可选补充要求，留空使用计划目标" : "输入本次任务"}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
            />
          </section>
        )}

        {!ordinary && (
          <section className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-medium text-secondary">参与模型</h3>
              <div className="flex items-center gap-1.5">
                {selected.length < max && (
                  <button
                    className={secondaryButton}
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
                    className={secondaryButton}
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
            </div>
            <div className="divide-y divide-line rounded-xl border border-line bg-surface">
              {selected.map((_, i) => (
                <TargetCard
                  key={i}
                  index={i}
                  target={targets[i]!}
                  mode={mode}
                  providers={available}
                  change={(value) => setTargets(targets.map((t, j) => (i === j ? value : t)))}
                />
              ))}
            </div>
          </section>
        )}

        <section className="space-y-2">
          <h3 className="text-xs font-medium text-secondary">预算与并发</h3>
          <div className="divide-y divide-line rounded-xl border border-line bg-surface">
            <div className="flex flex-wrap items-center justify-between gap-4 px-4 py-3">
              <div className="min-w-0">
                <label htmlFor="parallel-token-budget" className="font-medium text-ink">
                  本次 Token 总预算
                </label>
                <p className="mt-0.5 text-[11px] text-secondary">
                  按输入估算与最大输出预留额度，服务商实际计费可能不同
                </p>
              </div>
              <input
                id="parallel-token-budget"
                className={field + " w-40 shrink-0"}
                type="number"
                placeholder="不限"
                min={1}
                max={100000000}
                step={1}
                value={limit}
                onChange={(e) => setLimit(e.target.value)}
              />
            </div>
            <SlotsRow />
          </div>
        </section>

        {!ordinary && (
          <p className="text-[11px] leading-relaxed text-secondary">
            仅发送本次任务及所选计划，不附带历史、记忆、附件或工具；结果会保存至当前会话。
          </p>
        )}

        {(failed ||
          invalidLimit ||
          primaryUnavailable ||
          partialPrice ||
          invalidPrice ||
          missing ||
          addressed ||
          (duplicate && !invalid)) && (
          <div role="alert" className="rounded-xl bg-hover px-3.5 py-2.5 text-xs text-accent">
            {failed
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
                          : "请选择不同模型。"}
          </div>
        )}

        <div className="flex items-center justify-end gap-2 pt-1">
          <button type="button" className={secondaryButton} onClick={close}>
            取消
          </button>
          <button
            className="rounded-lg bg-ink px-4 py-2 text-xs font-medium text-canvas transition-opacity hover:opacity-90 disabled:opacity-40"
            disabled={!ready || sending}
            type="submit"
          >
            {ordinary ? "应用至下一次发送" : "确认并执行"}
          </button>
        </div>
      </form>
    </SettingsDialog>
  );
}
