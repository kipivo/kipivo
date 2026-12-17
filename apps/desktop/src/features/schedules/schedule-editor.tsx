import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { cn, uiButton } from "@kipivo/ui";
import { CalendarClock } from "@kipivo/ui/icons";
import { toast } from "@kipivo/ui/toast";
import type {
  ScheduleForm,
  ScheduleProposal,
  ScheduleReceipt,
  ScheduleReview,
} from "../../mygo.gen";
import { confirmSchedule, reviewSchedule, scheduleError } from "./bridge";
import { cadence, emptySchedule, instantLabel, issues, type ScheduleModel } from "./schedule";
import { ScheduleFields } from "./schedule-fields";
import type { useScheduleReceipt } from "./useScheduleReceipt";

export type ScheduleEdit = { request: ScheduleReview; proposal?: ScheduleProposal };
export type ScheduleSettings = (tab: "联网" | "模型" | "定时", botId?: string) => void;

export function PendingSchedule({
  receipt,
  inspect,
}: {
  receipt: ReturnType<typeof useScheduleReceipt>;
  inspect?: () => void;
}) {
  if (!receipt.unknown) return null;
  return (
    <div role="alert" className="flex flex-wrap items-center gap-2 py-2 text-xs text-ink">
      <span>上次操作未收到回执，请先核对定时任务，避免重复创建。</span>
      {inspect && (
        <button type="button" className={uiButton.secondary} onClick={inspect}>
          查看定时任务
        </button>
      )}
      <button type="button" className={uiButton.secondary} onClick={receipt.refresh}>
        查询回执
      </button>
      <button type="button" className={uiButton.danger} onClick={receipt.dismiss}>
        忽略记录
      </button>
    </div>
  );
}

const confirmLabels: Record<string, string> = {
  create: "确认定时",
  replace: "确认修改并启用",
  resume: "确认恢复",
  "occurrence.retry": "确认重试一次",
};

function ReviewDetails({ proposal: p }: { proposal: ScheduleProposal }) {
  const f = p.form;
  if (!f) return null;
  const retry = p.operation === "occurrence.retry";
  const model = f.action === "agent.prompt";
  const legacy = f.action === "legacy";
  const repeat = f.kind !== "once" && !retry;
  const end = f.count
    ? "剩余 " + (f.count - p.slots) + " 次（含跳过的次数）"
    : f.until
      ? "截至 " + f.until.replace("T", " ") + " UTC" + f.untilOffset
      : "持续执行";
  return (
    <div className="space-y-2 leading-5 text-secondary [overflow-wrap:anywhere]">
      <div>
        <p className="font-medium text-ink">
          {f.name} · {retry ? "立即重试一次" : p.cronExpr || cadence(f)}
          {repeat && " · " + end}
        </p>
        {p.previewMs?.map((ms, i) => (
          <p key={ms} className={cn("tabular-nums", i === 0 && "text-sm font-medium text-ink")}>
            {instantLabel(ms, f.timezone)}
          </p>
        ))}
        <p>
          {f.timezone}
          {!retry && " · 错过两分钟后" + (f.missedPolicy === "skip" ? "跳过" : "补执行最近一次")}
        </p>
        {f.kind === "calendar" && !retry && (
          <p>跳过不存在的日期和时间，同一时间出现两次时只执行第一次。</p>
        )}
      </div>
      {f.text && <p className="whitespace-pre-wrap text-ink">{f.text}</p>}
      <div>
        {model || legacy ? (
          <>
            <p>
              {[p.botName, p.providerName || f.providerId, f.modelId].filter(Boolean).join(" · ")}
            </p>
            {model && (
              <p>
                {f.requireSearch ? "每次必须联网搜索，查不到时停止" : "不使用工具"} · 不带聊天历史 ·
                连续两分钟无输出时停止
              </p>
            )}
          </>
        ) : (
          <p>
            {f.action === "local.clock" ? "到时读取本机时间" : "原样显示提醒文字"}
            ，执行时不调用模型。
          </p>
        )}
        <p>
          {p.originConversationId ? "结果显示在原对话和任务中心" : "结果显示在任务中心"}。请保持
          Kipivo 或后台服务运行。
        </p>
      </div>
    </div>
  );
}

export function ScheduleEditor({
  initial,
  scope,
  model,
  settings,
  switchModel,
  beforeConfirm,
  accepted,
  close,
  sendChat,
  attachments,
  unknown,
}: {
  initial: ScheduleEdit;
  scope: string;
  model?: ScheduleModel;
  settings: ScheduleSettings;
  switchModel?: (form: ScheduleForm) => void;
  beforeConfirm?: () => Promise<boolean>;
  accepted: (receipt: ScheduleReceipt) => void;
  close: () => void;
  sendChat?: () => void;
  attachments?: boolean;
  unknown: () => void;
}) {
  const { request } = initial;
  const [proposal, setProposal] = useState(initial.proposal);
  const [form, setForm] = useState(() => initial.proposal?.form ?? request.form ?? emptySchedule());
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [expired, setExpired] = useState("");
  const pending = useRef<AbortController | null>(null);
  const requestId = useRef("");
  const body = useRef<HTMLDivElement>(null);
  const editable = request.operation === "create" || request.operation === "replace";
  const review = proposal?.route === "review" && !!proposal.reviewId && !!proposal.form;
  const manage = proposal?.route === "manage";
  const issue =
    proposal?.issue === "model_required" && form.requireSearch ? "tools_required" : proposal?.issue;
  const expires = proposal?.expiresMs;
  const id = proposal?.reviewId;
  const stale = !!id && expired === id;
  useLayoutEffect(() => () => pending.current?.abort(), []);
  useEffect(() => {
    if (!expires || !id) return;
    const timer = window.setTimeout(() => setExpired(id), Math.max(0, expires - Date.now()));
    return () => window.clearTimeout(timer);
  }, [id, expires]);
  function edit() {
    setProposal(undefined);
    setError("");
    requestId.current = "";
    body.current?.scrollTo(0, 0);
  }
  async function submit() {
    if (pending.current) return;
    if (
      !review &&
      editable &&
      form.tokenLimit != null &&
      (!Number.isInteger(form.tokenLimit) || form.tokenLimit < 1 || form.tokenLimit > 100_000_000)
    ) {
      setError(issues.invalid_budget ?? "请检查每次 Token 预算。");
      return;
    }
    if (
      !review &&
      editable &&
      (form.until === "" ||
        (form.count != null && (!Number.isInteger(form.count) || form.count <= 0)))
    ) {
      setError(issues.invalid_end ?? "请检查结束条件。");
      return;
    }
    const controller = new AbortController();
    pending.current = controller;
    const { signal } = controller;
    setBusy(true);
    setError("");
    try {
      if (!review || stale) {
        const next = await reviewSchedule(editable ? { ...request, form } : request, signal);
        if (signal.aborted) return;
        requestId.current = "";
        setProposal(next);
        if (next.form) setForm(next.form);
        body.current?.scrollTo(0, 0);
        return;
      }
      if (beforeConfirm && !(await beforeConfirm())) {
        if (!signal.aborted) setError("草稿已变化或未能保存，请检查内容后重试。");
        return;
      }
      if (signal.aborted) return;
      requestId.current ||= crypto.randomUUID();
      const receipt = await confirmSchedule(scope, proposal, requestId.current);
      if (signal.aborted) return;
      toast.success(
        receipt.operation === "occurrence.retry"
          ? "已提交本次重试"
          : receipt.operation === "create"
            ? "已创建定时任务"
            : "已更新定时任务",
      );
      accepted(receipt);
    } catch (cause) {
      if (signal.aborted) return;
      if (String(cause).includes("schedule.unknown")) {
        unknown();
        close();
        return;
      }
      if (id) setExpired(id);
      setError(scheduleError(cause));
    } finally {
      if (!signal.aborted) {
        pending.current = null;
        setBusy(false);
      }
    }
  }
  return (
    <section
      aria-label="定时任务预览"
      className={cn(
        "flex min-w-0 flex-col gap-2 py-2 text-xs",
        request.source && "max-h-[min(56vh,calc(100dvh-14rem))] border-b border-line",
      )}
    >
      <output className="flex flex-wrap items-center gap-1.5 font-medium text-ink">
        <CalendarClock size={15} />
        {manage
          ? "管理已有定时任务"
          : review
            ? "核对定时任务"
            : editable
              ? "设置定时任务"
              : "检查定时任务"}
      </output>
      <div ref={body} className="min-h-0 space-y-2 overflow-y-auto overscroll-contain pe-1">
        {attachments && <p className="text-secondary">定时任务只使用文字，附件留在当前对话中。</p>}
        {manage ? (
          <p className="text-secondary">请在定时任务中选择要修改、暂停或取消的任务。</p>
        ) : review ? (
          <ReviewDetails proposal={proposal} />
        ) : (
          <>
            {issue && (
              <p role="alert" className="text-accent">
                {issues[issue] ?? issues.invalid_input}
              </p>
            )}
            {(issue === "model_required" ||
              issue === "tools_required" ||
              issue === "grant_required") && (
              <button
                type="button"
                className={uiButton.secondary}
                disabled={busy}
                onClick={() => {
                  if (editable) edit();
                  if (switchModel) switchModel(form);
                  else
                    settings(
                      issue === "model_required" ? "模型" : "联网",
                      proposal?.botId ?? request.botId,
                    );
                }}
              >
                {issue === "model_required" ? "查看模型设置" : "设置联网"}
              </button>
            )}
            {editable && (
              <fieldset disabled={busy} className="min-w-0">
                <ScheduleFields
                  value={form}
                  model={model}
                  issue={issue}
                  offsets={proposal?.offsets}
                  onChange={(value) => {
                    setForm(value);
                    setProposal(undefined);
                    setError("");
                  }}
                />
              </fieldset>
            )}
          </>
        )}
      </div>
      {review && (form.action === "agent.prompt" || form.action === "legacy") && (
        <p className="font-medium text-ink tabular-nums">
          {form.action === "agent.prompt" &&
            (form.tokenLimit
              ? "每次预算 " + form.tokenLimit + " Token（含各轮输入和输出） · "
              : "跟随模型设置，无额外 Token 上限 · ")}
          {form.kind !== "once" && request.operation !== "occurrence.retry"
            ? "每次运行可能产生费用，请留意累计用量。"
            : "本次运行可能产生费用。"}
        </p>
      )}
      {(error || stale) && (
        <p role="alert" className="text-accent">
          {error || "预览已过期，请重新核对时间。"}
        </p>
      )}
      <div className="flex flex-wrap items-center justify-end gap-2">
        {sendChat && (
          <button
            type="button"
            disabled={busy}
            className="me-auto py-1 text-secondary hover:text-ink"
            onClick={sendChat}
          >
            作为普通消息发送
          </button>
        )}
        <button type="button" className={uiButton.secondary} disabled={busy} onClick={close}>
          取消
        </button>
        {review && editable && (
          <button type="button" className={uiButton.secondary} disabled={busy} onClick={edit}>
            编辑
          </button>
        )}
        {manage ? (
          <button type="button" className={uiButton.primary} onClick={() => settings("定时")}>
            管理定时任务
          </button>
        ) : (
          <button
            key={id ?? "preview"}
            type="button"
            className={uiButton.primary}
            disabled={busy}
            onKeyDown={(event) => {
              if (event.repeat) event.preventDefault();
            }}
            onClick={() => void submit()}
          >
            {busy
              ? "处理中…"
              : stale
                ? "重新预览"
                : review
                  ? confirmLabels[request.operation]
                  : "预览定时任务"}
          </button>
        )}
      </div>
    </section>
  );
}
