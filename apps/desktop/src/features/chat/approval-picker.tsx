import { useId, useRef } from "react";
import { Check, Hand, Search, Globe, ChevronDown } from "@kipivo/ui/icons";

const choices = [
  {
    scope: "search",
    icon: Search,
    label: "本轮允许搜索",
    help: "允许发送搜索词。读取网页仍按 Bot 授权执行。",
  },
  {
    scope: "web",
    icon: Globe,
    label: "本轮允许联网",
    help: "允许搜索和读取公开网页，将结果返回模型。",
  },
] as const;
type Scope = "" | (typeof choices)[number]["scope"];

export function ApprovalPicker({
  scope,
  autoSearch,
  autoFetch,
  supported,
  disabled,
  openModelSettings,
  setScope,
}: {
  scope: Scope;
  autoSearch: boolean;
  autoFetch: boolean;
  supported: boolean;
  disabled: boolean;
  openModelSettings: () => void;
  setScope: (scope: Scope) => void;
}) {
  const id = useId();
  const menu = useRef<HTMLDivElement>(null);
  if (!supported) {
    return (
      <button
        type="button"
        disabled={disabled}
        onClick={openModelSettings}
        title="在模型能力中确认工具调用，才能使用联网搜索"
        aria-label="工具未启用，查看模型能力"
        className="flex shrink-0 items-center gap-1 rounded-full bg-hover px-2 py-1 hover:text-ink disabled:opacity-60"
      >
        <Globe size={14} />
        工具未启用
      </button>
    );
  }
  const defaults =
    autoSearch && autoFetch
      ? "自动联网"
      : autoSearch
        ? "自动搜索"
        : autoFetch
          ? "自动读网页"
          : "请求批准";
  const botDefaults = {
    scope: "" as const,
    icon: autoSearch || autoFetch ? Globe : Hand,
    label: defaults,
    help: "沿用 Bot 授权，未授权的联网操作会先询问。",
  };
  const options = [botDefaults, ...choices];
  const current = options.find((c) => c.scope === scope) ?? botDefaults;
  return (
    <>
      <button
        type="button"
        disabled={disabled}
        popoverTarget={id}
        title={disabled ? "模型暂不可用或正在执行" : "本轮联网审批"}
        aria-label="本轮联网审批"
        className="flex shrink-0 items-center gap-1 rounded-full bg-hover px-2 py-1 disabled:opacity-60 data-[granted=true]:text-accent"
        data-granted={!!scope || autoSearch || autoFetch}
      >
        <current.icon size={14} />
        {current.label}
        <ChevronDown size={12} />
      </button>
      <div
        popover="auto"
        ref={menu}
        id={id}
        className="fixed inset-auto bottom-14 left-[max(1rem,calc(50%-11rem))] max-h-[75dvh] w-[min(22rem,90vw)] overflow-y-auto rounded-2xl border border-line bg-surface p-2 text-left shadow-lg"
      >
        <p className="px-2 py-1 text-xs text-secondary">仅下一次发送 · 不改变 Bot 和定时任务权限</p>
        {options.map((c) => (
          <button
            type="button"
            key={c.scope}
            aria-pressed={scope === c.scope}
            className="flex w-full items-center gap-2 rounded-xl p-2 text-left text-ink hover:bg-hover"
            onClick={() => {
              setScope(c.scope);
              menu.current?.hidePopover();
            }}
          >
            <c.icon size={17} />
            <span className="flex-1">
              <strong className="text-sm">{c.label}</strong>
              <span className="block text-xs text-secondary">{c.help}</span>
            </span>
            {scope === c.scope && <Check size={16} className="text-accent" />}
          </button>
        ))}
      </div>
    </>
  );
}
