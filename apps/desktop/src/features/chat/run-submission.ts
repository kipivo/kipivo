import { formatAppError } from "../../lib/app-error";
import type { ConversationClient } from "./bridge";
import type { ConversationSelection } from "./conversation-selection";
import type { StartRunInput } from "./types";
import type { createDraftQueue } from "./conversation-state";

type RunClient = Pick<ConversationClient, "startRun" | "acceptedRun" | "getConversation">;

// A receipt may reconcile a lost reply, but cannot override an explicit
// conflict with another intent or attempt mode.
export async function submitWithReceipt(
  gateway: Pick<RunClient, "acceptedRun">,
  id: string,
  requestId: string,
  current: () => boolean,
  submit: () => Promise<unknown>,
) {
  try {
    await submit();
  } catch (cause) {
    if (!current()) return;
    if (String(cause).includes("REQUEST_CONFLICT")) throw cause;
    const accepted = await gateway.acceptedRun?.(id, requestId).catch(() => "");
    if (!accepted) throw cause;
  }
}

function rejection(cause: unknown) {
  const detail = String(cause);
  if (detail.includes("bot.") && detail.includes("TOOL_DENIED"))
    return formatAppError(cause, "请检查接收方和引用会话。");
  if (detail.includes("REQUEST_CONFLICT")) return "请求内容与已有记录冲突，请核对对话后重试。";
  if (detail.includes("STALE_SELECTION")) return "会话版本已更新，请检查后重新发送。";
  if (detail.includes("RUN_BUSY")) return "本对话正在生成，请等待完成。";
  if (detail.includes("UNSUPPORTED_CAPABILITY") && detail.includes("schedule."))
    return formatAppError(cause, "请检查模型和定时设置后重试。");
  if (
    /UNSUPPORTED_CAPABILITY|PROVIDER_UNAVAILABLE|INVALID_CREDENTIALS|CONTEXT_OVERFLOW/.test(detail)
  )
    return "未能发送，请检查模型配置和上下文限制。";
}

// Track ambiguity per conversation, independently of which view is open.
// A failed read after acceptance must never turn into a second admission.
export function createRunSubmissions() {
  const pending = new Map<string, StartRunInput>();
  const sending = new Set<string>();
  async function submit(
    gateway: RunClient,
    selection: ConversationSelection,
    drafts: Pick<ReturnType<typeof createDraftQueue>, "admit">,
    request: StartRunInput,
    resetComposer: () => void,
  ) {
    const { conversationId: id, intent, content, clientRequestId } = request;
    if (sending.has(id) || !selection.live() || selection.selectedId() !== id) return false;
    sending.add(id);
    pending.set(id, request);
    try {
      const result = await selection.run("未能发送", async (view) => {
        let failure: string | undefined;
        try {
          await drafts.admit(id, intent === "send" ? content : undefined, () =>
            submitWithReceipt(gateway, id, clientRequestId, selection.live, () =>
              gateway.startRun(request),
            ),
          );
          pending.delete(id);
        } catch (cause) {
          const reason = rejection(cause);
          if (reason) pending.delete(id);
          failure = reason ?? "请求未确认，保留了输入。重试相同操作会复用请求编号。";
        }
        if (!selection.live()) return false;
        if (!view.current()) return !failure;
        if (!failure) resetComposer();
        try {
          view.apply(await gateway.getConversation(id));
        } catch {
          if (!failure) view.report("已接收，暂时无法读取回答，请重新打开对话。");
        }
        if (failure) view.report(failure);
        return !failure;
      });
      return result ?? false;
    } finally {
      sending.delete(id);
    }
  }
  return {
    submit,
    previous: (id: string) => pending.get(id),
    forget: (id: string) => pending.delete(id),
  };
}
