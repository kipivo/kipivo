import { CancelBranch } from "./cancel-branch";
import { DelegationCard } from "../bots/delegation-card";
import type { ToolTimelineItem } from "./tool-timeline";

interface ToolTimelineViewProps {
  openConversation: (id: string) => void;
  openWeb: () => void;
  items: ToolTimelineItem[];
  activeRunId: string | null;
  resolvingCallId: string | null;
  onResolveApproval: (
    callId: string,
    choice: "allow_once" | "allow_run" | "deny",
    capabilities?: string[],
  ) => void;
}

export function ToolTimelineView({
  items,
  activeRunId,
  resolvingCallId,
  openConversation,
  openWeb,
  onResolveApproval,
}: ToolTimelineViewProps) {
  if (items.length === 0) return null;

  return (
    <ul className="space-y-2" aria-label="工具调用记录">
      {items.map((item) =>
        item.toolName === "model_work" ? (
          <li
            key={item.runId + item.callId}
            className="grid gap-1 rounded-xl border border-line bg-surface px-3 py-2 text-xs"
          >
            <div className="flex items-center justify-between gap-2">
              <strong className="font-medium">
                {item.displaySummary} {item.needs?.length ? "· 依赖 " + item.needs.join("、") : ""}
              </strong>
              {item.status === "requested" && item.runId === activeRunId ? (
                <CancelBranch item={item} />
              ) : (
                <span className="text-secondary">
                  {item.status === "completed"
                    ? "已完成"
                    : item.status === "blocked"
                      ? "前序步骤未完成"
                      : item.status === "requested"
                        ? "已中断"
                        : item.status === "cancelled" || item.errorCode === "RUN_CANCELLED"
                          ? "已取消"
                          : "未完成 · " + (item.errorCode ?? "模型不可用")}
                </span>
              )}
            </div>
            <div className="flex flex-wrap gap-2 text-secondary tabular-nums">
              <span className="break-all">{item.destination}</span>
              {item.durationMs != null && <span>{item.durationMs} ms</span>}
              {item.tokens != null && <span>{item.tokens} Token</span>}
              {item.cost != null && <span>约 ${item.cost.toFixed(6)}</span>}
            </div>
          </li>
        ) : item.toolName.startsWith("delegate_bot_") ? (
          <DelegationCard
            key={JSON.stringify([item.runId, item.callId])}
            item={item}
            active={item.runId === activeRunId}
            busy={resolvingCallId === item.callId}
            open={openConversation}
            resolve={(choice) => onResolveApproval(item.callId, choice)}
          />
        ) : (
          <li
            key={JSON.stringify([item.runId, item.callId])}
            className="rounded-xl border border-line bg-surface px-3 py-2 text-xs"
          >
            <div className="flex items-center justify-between gap-2 text-[11px] text-secondary">
              <span className="font-medium text-ink">
                {item.toolName === "web_search"
                  ? "网页搜索"
                  : item.toolName === "fetch_content"
                    ? "读取网页"
                    : item.toolName.startsWith("plugin_")
                      ? "插件工具"
                      : item.toolName.startsWith("read_skill_")
                        ? "读取技能"
                        : item.toolName}
              </span>
              <span>
                {item.status === "waiting_approval"
                  ? item.runId === activeRunId
                    ? "等待确认"
                    : "审批已结束"
                  : item.status === "completed"
                    ? "已完成"
                    : item.status === "cancelled"
                      ? "已取消"
                      : item.status === "denied"
                        ? "已拒绝"
                        : item.status === "expired"
                          ? "审批已过期"
                          : item.status === "blocked"
                            ? "已拦截"
                            : item.status === "failed"
                              ? "执行失败"
                              : "执行中"}
              </span>
            </div>
            {item.status === "failed" && item.toolName === "web_search" && (
              <p className="mt-1 text-xs text-secondary">
                {item.errorCode === "SEARCH_BLOCKED"
                  ? "搜索地址指向非公网地址，连接已拦截。"
                  : "搜索失败，请检查搜索源和网络。"}
                <button
                  type="button"
                  className="ml-1 font-medium text-accent hover:underline"
                  onClick={openWeb}
                >
                  检查联网设置
                </button>
              </p>
            )}
            {item.status === "waiting_approval" && item.runId === activeRunId && (
              <p className="mt-1 text-xs text-secondary">
                {item.toolName.startsWith("mcp_")
                  ? "将把模型生成的参数发送至此 MCP 服务，结果将返回模型。本轮授权仅限该工具。"
                  : item.toolName.startsWith("plugin_")
                    ? "插件将在本机处理模型传入的参数，结果将返回模型。本轮授权仅限该工具。"
                    : item.toolName.startsWith("read_skill_")
                      ? "此文件将发送给模型。本轮授权允许读取该技能包内的其他文本文件。"
                      : "本轮许可涵盖搜索与公开网页读取，结果将返回模型。"}
                {item.expiresAt && " 截止 " + new Date(item.expiresAt).toLocaleTimeString()}
              </p>
            )}
            {item.finishedAt && item.requestedAt && (
              <span className="text-secondary">
                {Math.max(
                  0,
                  new Date(item.finishedAt).getTime() - new Date(item.requestedAt).getTime(),
                )}{" "}
                ms
              </span>
            )}
            {item.content && (
              <details>
                <summary className="cursor-pointer text-secondary">执行详情</summary>
                <p className="max-h-40 overflow-auto whitespace-pre-wrap wrap-anywhere">
                  {item.content.slice(0, 4000)}
                  {item.content.length > 4000 ? "…" : ""}
                </p>
              </details>
            )}
            {item.displaySummary ? (
              <p className="mt-1 wrap-anywhere text-[11px] text-secondary">
                {item.displaySummary}
                {item.destination ? ` · ${item.destination}` : ""}
              </p>
            ) : null}
            {item.status === "waiting_approval" && item.runId === activeRunId ? (
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={resolvingCallId === item.callId}
                  onClick={() =>
                    onResolveApproval(
                      item.callId,
                      "allow_once",
                      item.capability ? [item.capability] : undefined,
                    )
                  }
                  className="rounded-lg bg-ink px-2.5 py-1 text-[11px] font-medium text-canvas disabled:opacity-50"
                >
                  仅允许此次
                </button>
                <button
                  type="button"
                  disabled={resolvingCallId === item.callId}
                  onClick={() =>
                    onResolveApproval(
                      item.callId,
                      "allow_run",
                      item.suggestedCapabilities ?? ["web_search", "fetch_content"],
                    )
                  }
                  className="rounded-lg border border-line px-2.5 py-1 text-[11px] text-ink hover:border-accent disabled:opacity-50"
                >
                  本轮允许
                </button>
                <button
                  type="button"
                  disabled={resolvingCallId === item.callId}
                  onClick={() => onResolveApproval(item.callId, "deny")}
                  className="rounded-lg border border-line px-2.5 py-1 text-[11px] text-secondary hover:text-ink disabled:opacity-50"
                >
                  拒绝
                </button>
              </div>
            ) : null}
            {item.sources && item.sources.length > 0 ? (
              <ul className="mt-1.5 space-y-0.5 text-[11px]">
                {item.sources.slice(0, 5).map((src) => (
                  <li key={src.id} className="truncate text-accent">
                    <a
                      href={src.url}
                      target="_blank"
                      rel="noreferrer noopener"
                      className="hover:underline"
                    >
                      {src.title}
                    </a>
                  </li>
                ))}
              </ul>
            ) : null}
          </li>
        ),
      )}
    </ul>
  );
}
