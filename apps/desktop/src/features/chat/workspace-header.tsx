import {
  CalendarClock,
  ListChecks,
  Check,
  Download,
  PanelLeft,
  Pin,
  PinOff,
  Search,
  Settings2,
} from "@kipivo/ui/icons";
import type { BotView } from "../../mygo.gen";
import type { SettingsTab } from "../settings/workspace-settings-dialog";
import type { ConversationSnapshot } from "./types";

export function WorkspaceHeader({
  selected,
  currentBot,
  busy,
  exported,
  copiedId,
  onOpenDrawer,
  onTogglePin,
  onCopyId,
  onExport,
  onLeave,
  onOpenSearch,
  onOpenTasks,
  onOpenSettings,
}: {
  selected: ConversationSnapshot | null;
  currentBot?: BotView;
  busy: boolean;
  exported: boolean;
  copiedId: string | null;
  onOpenDrawer: () => void;
  onTogglePin: (id: string, pinned: boolean) => void;
  onCopyId: (id: string) => void;
  onExport: () => void;
  onLeave: () => void;
  onOpenSearch: () => void;
  onOpenTasks: () => void;
  onOpenSettings: (tab: SettingsTab) => void;
}) {
  return (
    <header className="flex min-h-12 items-center gap-1 border-b border-line px-3 text-xs text-secondary max-sm:gap-0 max-sm:px-1 max-sm:[&_button]:px-1.5 [&_button]:flex [&_button]:items-center [&_button]:gap-1 [&_button]:rounded-lg [&_button]:px-2 [&_button]:py-1.5 [&_button]:transition-colors [&_button:hover]:bg-hover [&_button:hover]:text-ink">
      <button type="button" aria-label="打开会话列表" className="md:!hidden" onClick={onOpenDrawer}>
        <PanelLeft size={16} />
      </button>
      <h2 className="min-w-0 flex-1 truncate text-sm font-medium text-ink">
        {selected?.title || "本地对话"}
      </h2>

      {selected && (
        <>
          <button
            type="button"
            disabled={busy}
            title={selected.pinnedAt ? "取消置顶" : "置顶对话"}
            aria-label={selected.pinnedAt ? "取消置顶" : "置顶对话"}
            onClick={() => onTogglePin(selected.id, !selected.pinnedAt)}
          >
            {selected.pinnedAt ? <PinOff size={14} /> : <Pin size={14} />}
            <span className="hidden min-[940px]:inline">
              {selected.pinnedAt ? "取消置顶" : "置顶"}
            </span>
          </button>
          <button
            type="button"
            aria-label="复制会话 ID"
            title={copiedId === selected.id ? "已复制会话 ID" : "复制会话 ID · " + selected.id}
            onClick={() => onCopyId(selected.id)}
          >
            {copiedId === selected.id ? (
              <Check size={14} />
            ) : (
              <span className="font-mono text-[11px]">ID</span>
            )}
          </button>
          <button
            type="button"
            title="导出为 Markdown"
            aria-label="导出为 Markdown"
            onClick={onExport}
          >
            {exported ? <Check size={14} /> : <Download size={14} />}
            <span className="hidden min-[940px]:inline">{exported ? "已导出" : "导出"}</span>
          </button>
          <button type="button" className="whitespace-nowrap" disabled={busy} onClick={onLeave}>
            返回列表
          </button>
          <span aria-hidden="true" className="mx-1 hidden h-4 w-px bg-line sm:inline-block" />
        </>
      )}

      <button type="button" title="全局搜索 (⌘K)" aria-label="全局搜索" onClick={onOpenSearch}>
        <Search size={14} />
        <span className="hidden sm:inline">搜索</span>
        <kbd className="hidden rounded border border-line bg-canvas px-1 text-[10px] text-secondary sm:inline">
          ⌘K
        </kbd>
      </button>
      {currentBot && (
        <button
          type="button"
          disabled={busy}
          className="min-w-0 max-w-32 max-sm:max-w-20"
          onClick={() => onOpenSettings("Bot")}
        >
          <span className="truncate">Bot · {currentBot.name}</span>
        </button>
      )}
      <button type="button" aria-label="任务中心" title="任务中心" onClick={onOpenTasks}>
        <ListChecks size={14} />
        <span className="hidden min-[1040px]:inline">任务</span>
      </button>
      <button type="button" aria-label="定时" title="定时" onClick={() => onOpenSettings("定时")}>
        <CalendarClock size={14} />
        <span className="hidden min-[940px]:inline">定时</span>
      </button>
      <button type="button" aria-label="模型" title="模型" onClick={() => onOpenSettings("模型")}>
        <Settings2 size={14} />
        <span className="hidden min-[940px]:inline">模型</span>
      </button>
      <button
        type="button"
        className="whitespace-nowrap hover:text-accent"
        onClick={() => onOpenSettings("账号")}
      >
        账号设置
      </button>
    </header>
  );
}
