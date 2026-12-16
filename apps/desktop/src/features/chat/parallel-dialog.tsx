import { useState, useEffect } from "react";
import {
  Chat,
  Providers,
  type ProviderView,
  type WorkTarget,
  type TaskPlan,
  type Limits,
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
const field = "min-w-0 rounded-lg border border-line bg-canvas px-2 py-1.5";
const button = "rounded-lg border border-line px-2 py-1.5 hover:bg-hover disabled:opacity-50";

function Target({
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
    <fieldset className="grid gap-2 rounded-xl border border-line px-3 pb-3">
      <legend className="px-1 font-medium">{name}</legend>
      <div className="grid grid-cols-[2fr_3fr] gap-2">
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
      <details className="text-secondary">
        <summary className="cursor-pointer">估算费用 · 可选</summary>
        <div className="mt-2 grid grid-cols-2 gap-2">
          {(["inputPrice", "outputPrice"] as const).map((k, i) => (
            <label key={k} className="grid gap-1">
              {i ? "输出" : "输入"}美元 / 百万 Token
              <input
                type="number"
                className={field}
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
      </details>
    </fieldset>
  );
}

function Slots() {
  const [limits, setLimits] = useState<Limits>();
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
    <details className="text-secondary">
      <summary className="cursor-pointer">
        工作区并发上限 · {limits.global} / {limits.provider} / {limits.model}
      </summary>
      <div className="my-2 grid grid-cols-3 gap-2">
        {(["global", "provider", "model"] as const).map((key, i) => (
          <label className="grid gap-1" key={key}>
            {["总计", "单服务商", "单模型"][i]}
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
      <button
        type="button"
        disabled={!valid}
        className={button}
        onClick={() =>
          void Chat.setModelLimits(limits).then(
            () => setNote("已应用至当前工作区，重新打开后恢复默认值"),
            () => setNote("无法调整上限"),
          )
        }
      >
        应用上限
      </button>{" "}
      {valid ? note : "总计 ≥ 单服务商 ≥ 单模型，最多 32 路"}
    </details>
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
    <SettingsDialog title="并行任务" close={close}>
      <form
        className="grid gap-3 text-xs"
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
        <div className="grid grid-cols-3 gap-1 rounded-xl bg-hover p-1">
          {(Object.keys(descriptions) as Mode[]).map((k) => (
            <button
              className="rounded-lg py-2 aria-pressed:bg-surface aria-pressed:text-accent"
              key={k}
              type="button"
              aria-pressed={k === mode}
              onClick={() => {
                setMode(k);
                if (targets.length === 1 && k !== "plan" && k !== "chat") {
                  setTargets([...targets, blank]);
                }
              }}
            >
              {descriptions[k][0]}
            </button>
          ))}
        </div>
        <p className="leading-relaxed text-secondary">{descriptions[mode][1]}</p>
        {isPlan && !missing && plan && (
          <div className="grid gap-1 rounded-xl bg-hover p-3">
            <strong>
              {plan.goal} · 版本 {plan.revision}
            </strong>
            {plan.steps.map((s, i) => (
              <span key={i} className={s.done ? "text-secondary line-through" : ""}>
                {i + 1}. {s.text} {s.dependsOn?.length ? " · 依赖 " + s.dependsOn.join("、") : ""}
              </span>
            ))}
          </div>
        )}
        {!ordinary && (
          <textarea
            aria-label="本次任务"
            className={field + " resize-y text-sm"}
            rows={3}
            placeholder={isPlan ? "可选补充要求，留空使用计划目标" : "输入本次任务"}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
          />
        )}
        {!ordinary &&
          selected.map((_, i) => (
            <Target
              key={i}
              index={i}
              target={targets[i]!}
              mode={mode}
              providers={available}
              change={(value) => setTargets(targets.map((t, j) => (i === j ? value : t)))}
            />
          ))}
        {!ordinary && (
          <div className="flex gap-2">
            {selected.length < max && (
              <button
                className={button}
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
                + 添加模型
              </button>
            )}
            {selected.length > min && (
              <button
                type="button"
                className={button}
                onClick={() => {
                  if (isPlan) {
                    setPlanUsesLight(false);
                    return;
                  }
                  setTargets(selected.slice(0, -1));
                }}
              >
                移除最后一个
              </button>
            )}
          </div>
        )}
        <label className="flex items-center justify-between gap-2">
          本次 Token 总预算
          <input
            className={field + " w-40"}
            type="number"
            placeholder="不限"
            min={1}
            max={100000000}
            step={1}
            value={limit}
            onChange={(e) => setLimit(e.target.value)}
          />
        </label>
        <Slots />
        <p className="leading-relaxed text-secondary">
          {!ordinary &&
            "仅发送本次任务及所选计划，不附带历史、记忆、附件或工具。结果会保存至当前会话。"}
          按输入估算与最大输出预留额度，服务商计费可能不同。
        </p>
        {failed && <p role="alert">发送未确认，已保留本次设置。请核对模型配置或重试。</p>}
        {invalidLimit ? (
          <p role="alert">Token 总预算需为 1 至 100000000 的整数。</p>
        ) : primaryUnavailable ? (
          <p role="alert">当前使用的是离线演示模型，请先切换到已配置的外部模型服务。</p>
        ) : partialPrice ? (
          <p role="alert">请同时填写输入和输出单价，免费项填 0。</p>
        ) : invalidPrice ? (
          <p role="alert">单价需在 0 至 1000000 之间。</p>
        ) : missing ? (
          <p role="alert">请先在「目标与计划」保存待执行步骤。</p>
        ) : addressed ? (
          <p role="alert">请在原输入框发送会话地址和技能指令。</p>
        ) : duplicate && !invalid ? (
          <p role="alert">请选择不同模型。</p>
        ) : null}
        <button
          className="rounded-xl bg-ink py-2.5 text-sm font-medium text-canvas disabled:opacity-40"
          disabled={!ready || sending}
          type="submit"
        >
          {ordinary ? "应用至下一次发送" : "确认并执行"}
        </button>
      </form>
    </SettingsDialog>
  );
}
