import { useMemo, useState, type ComponentType, type ReactNode } from "react";
import {
  Globe,
  Blocks,
  Plug,
  Puzzle,
  Bot,
  CalendarClock,
  Cpu,
  Info,
  Search,
  SlidersHorizontal,
  User,
  X,
} from "@kipivo/ui/icons";
import { KipivoIcon } from "@kipivo/ui";
import { useModalDialog } from "../../layouts/modal-layer";
import { useSession } from "../auth/session-gate";
import { DesktopVersion } from "../home/desktop-version";
import type { ScheduleSettings } from "../schedules/schedule-editor";
import { PreferencesSettingsContent } from "./preferences-settings-content";

export type SettingsTab =
  | "账号"
  | "偏好"
  | "模型"
  | "联网"
  | "Bot"
  | "定时"
  | "技能"
  | "插件"
  | "MCP"
  | "关于";

type NavItem = {
  id: SettingsTab;
  group: "账户" | "工作区" | "扩展与工具" | "其他";
  label: string;
  dialogTitle: string;
  keywords: string;
  icon: ComponentType<{ size?: number; className?: string }>;
};

const NAV_ITEMS: NavItem[] = [
  {
    id: "账号",
    group: "账户",
    label: "账户",
    dialogTitle: "账号设置",
    keywords: "账户 账号 昵称 头像 邮箱 密码 会话 退出 注销 登录 偏好 同步",
    icon: User,
  },
  {
    id: "偏好",
    group: "账户",
    label: "偏好设置",
    dialogTitle: "偏好设置",
    keywords: "偏好 外观 主题 深色 浅色 跟随系统 自动启动 开机 自启 同步",
    icon: SlidersHorizontal,
  },
  {
    id: "模型",
    group: "工作区",
    label: "模型服务",
    dialogTitle: "模型设置",
    keywords: "模型 服务 provider api key openai anthropic ollama 端点",
    icon: Cpu,
  },
  {
    id: "联网",
    group: "工作区",
    label: "联网搜索",
    dialogTitle: "联网搜索",
    keywords:
      "联网 权限 工具调用 检测 定时 搜索源 备用源 DuckDuckGo 必应 Bing Brave Tavily SearXNG 网页",
    icon: Globe,
  },
  {
    id: "Bot",
    group: "工作区",
    label: "Bot 管理",
    dialogTitle: "Bot设置",
    keywords: "bot 助手 提示词 记忆 网页搜索 权限 默认模型",
    icon: Bot,
  },
  {
    id: "技能",
    group: "扩展与工具",
    label: "技能",
    dialogTitle: "技能管理",
    keywords: "skill pi 资源 提示词 模板 prompts",
    icon: Blocks,
  },
  {
    id: "插件",
    group: "扩展与工具",
    label: "插件",
    dialogTitle: "插件管理",
    keywords: "Pi extensions plugin 本地工具",
    icon: Puzzle,
  },
  {
    id: "MCP",
    group: "扩展与工具",
    label: "MCP 服务",
    dialogTitle: "MCP 服务",
    keywords: "工具 mcp",
    icon: Plug,
  },
  {
    id: "定时",
    group: "工作区",
    label: "定时任务",
    dialogTitle: "定时设置",
    keywords: "定时 任务 调度 cron 计划 自动执行",
    icon: CalendarClock,
  },
  {
    id: "关于",
    group: "其他",
    label: "关于 Kipivo",
    dialogTitle: "关于 Kipivo",
    keywords: "关于 版本 快捷键 账号服务 信息",
    icon: Info,
  },
];

const GROUPS: NavItem["group"][] = ["账户", "工作区", "扩展与工具", "其他"];

function AboutSettingsContent() {
  const { native, apiUrl } = useSession();
  return (
    <div className="space-y-6">
      <div className="flex items-center gap-3.5 rounded-xl border border-line bg-surface px-4 py-4">
        <KipivoIcon size={40} className="shrink-0" />
        <div className="min-w-0">
          <p className="text-sm font-semibold text-ink">Kipivo</p>
          <p className="mt-0.5 text-xs text-secondary">
            {native ? <DesktopVersion /> : "浏览器预览"}
          </p>
        </div>
      </div>

      <section aria-label="环境信息" className="space-y-2.5">
        <h3 className="text-xs font-medium text-secondary">环境信息</h3>
        <div className="divide-y divide-line rounded-xl border border-line bg-surface text-xs">
          {apiUrl && (
            <div className="flex items-center justify-between gap-4 px-4 py-3">
              <span className="font-medium text-ink">账号服务</span>
              <span className="truncate text-secondary">{apiUrl}</span>
            </div>
          )}
          <div className="flex items-center justify-between gap-4 px-4 py-3">
            <span className="font-medium text-ink">本地工作区</span>
            <span className="text-secondary">独立账号隔离存储 · 支持离线恢复</span>
          </div>
        </div>
      </section>

      <section aria-label="快捷键" className="space-y-2.5">
        <h3 className="text-xs font-medium text-secondary">快捷键</h3>
        <div className="divide-y divide-line rounded-xl border border-line bg-surface text-xs">
          {[
            { label: "全局搜索对话", shortcut: "⌘K" },
            { label: "新建对话", shortcut: "⌘N" },
            { label: "打开设置", shortcut: "⌘," },
          ].map((item) => (
            <div key={item.label} className="flex items-center justify-between gap-4 px-4 py-2.5">
              <span className="text-ink">{item.label}</span>
              <kbd className="rounded-md border border-line bg-canvas px-2 py-0.5 font-mono text-[11px] text-secondary">
                {item.shortcut}
              </kbd>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}

export function WorkspaceSettingsDialog({
  tab,
  onSelectTab,
  onClose,
  renderAccount,
  renderProviders,
  renderWeb,
  renderBots,
  renderIntegrations,
  renderSchedules,
}: {
  tab: SettingsTab;
  onSelectTab: (next: SettingsTab) => void;
  onClose: () => void;
  renderAccount: () => ReactNode;
  renderProviders: () => ReactNode;
  renderWeb: (fromSchedule: boolean, botId?: string) => ReactNode;
  renderBots: () => ReactNode;
  renderIntegrations: (kind: "技能" | "插件" | "MCP") => ReactNode;
  renderSchedules: (settings: ScheduleSettings) => ReactNode;
}) {
  const dialog = useModalDialog({ onBackdrop: onClose });
  const [query, setQuery] = useState("");
  const [returnToSchedule, setReturnToSchedule] = useState<{ botId?: string }>();
  const keepSchedule = !!returnToSchedule && (tab === "联网" || tab === "模型");
  function select(next: SettingsTab) {
    setReturnToSchedule(undefined);
    onSelectTab(next);
  }

  const filteredItems = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return NAV_ITEMS;
    return NAV_ITEMS.filter(
      (item) =>
        item.label.toLowerCase().includes(q) ||
        item.group.toLowerCase().includes(q) ||
        item.keywords.toLowerCase().includes(q),
    );
  }, [query]);

  const activeMeta = NAV_ITEMS.find((item) => item.id === tab) ?? {
    id: "账号" as const,
    group: "账户" as const,
    label: "账户",
    dialogTitle: "账号设置",
    keywords: "",
    icon: User,
  };

  function renderContent() {
    switch (tab) {
      case "账号":
        return renderAccount();
      case "偏好":
        return <PreferencesSettingsContent />;
      case "模型":
        return renderProviders();
      case "联网":
        return renderWeb(keepSchedule, returnToSchedule?.botId);
      case "Bot":
        return renderBots();
      case "技能":
      case "插件":
      case "MCP":
        return renderIntegrations(tab);
      case "定时":
        return null;
      case "关于":
        return <AboutSettingsContent />;
    }
  }

  return (
    <dialog
      ref={dialog}
      aria-label={activeMeta.dialogTitle}
      onCancel={onClose}
      className="m-auto h-[min(86dvh,680px)] w-[min(94vw,860px)] overflow-hidden rounded-2xl border border-line bg-surface p-0 text-ink shadow-2xl backdrop:bg-black/35"
    >
      <div className="flex h-full min-h-0 flex-col sm:flex-row">
        <aside className="flex shrink-0 flex-col border-b border-line bg-canvas p-3 sm:w-[220px] sm:border-r sm:border-b-0">
          <label className="relative mb-3 block">
            <Search
              size={14}
              className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-secondary"
            />
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="搜索设置"
              aria-label="搜索设置"
              className="w-full rounded-lg border border-line bg-surface py-1.5 pr-2.5 pl-8 text-xs text-ink outline-none placeholder:text-secondary focus:border-ink/35"
            />
          </label>

          <nav
            aria-label="设置导航"
            className="flex gap-1 overflow-x-auto sm:min-h-0 sm:flex-1 sm:flex-col sm:gap-4 sm:overflow-y-auto"
          >
            {GROUPS.map((group) => {
              const items = filteredItems.filter((item) => item.group === group);
              if (!items.length) return null;
              return (
                <div
                  key={group}
                  className="flex shrink-0 items-center gap-1 sm:block sm:space-y-0.5"
                >
                  <p className="hidden px-2.5 pb-1 text-[11px] font-medium text-secondary sm:block">
                    {group}
                  </p>
                  {items.map((item) => {
                    const Icon = item.icon;
                    const active = item.id === tab;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        aria-current={active ? "page" : undefined}
                        onClick={() => select(item.id)}
                        className={`flex shrink-0 items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs transition-colors sm:w-full ${
                          active
                            ? "bg-hover font-medium text-ink"
                            : "text-secondary hover:bg-hover/70 hover:text-ink"
                        }`}
                      >
                        <Icon size={14} className="shrink-0" />
                        <span className="truncate">{item.label}</span>
                      </button>
                    );
                  })}
                </div>
              );
            })}
            {filteredItems.length === 0 && (
              <p className="px-2.5 py-2 text-xs text-secondary">没有匹配的设置项</p>
            )}
          </nav>
        </aside>

        <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-surface">
          <header className="flex shrink-0 items-center justify-between gap-3 px-6 pt-5 pb-3">
            <h2 className="text-base font-semibold tracking-[-0.01em] text-ink">
              {activeMeta.label}
            </h2>
            <button
              type="button"
              aria-label="关闭设置"
              className="rounded-full border border-line/70 p-1.5 text-secondary transition-colors hover:bg-hover hover:text-ink"
              onClick={onClose}
            >
              <X size={16} />
            </button>
          </header>
          {(tab === "定时" || keepSchedule) && (
            <div
              hidden={tab !== "定时"}
              className="min-h-0 flex-1 overflow-y-auto px-6 pt-1 pb-6 text-left"
            >
              {renderSchedules((next, botId) => {
                setReturnToSchedule(next === "定时" ? undefined : { botId });
                onSelectTab(next);
              })}
            </div>
          )}
          {tab !== "定时" && (
            <div key={tab} className="min-h-0 flex-1 overflow-y-auto px-6 pt-1 pb-6 text-left">
              {keepSchedule && (
                <button
                  type="button"
                  className="mb-3 text-xs font-medium text-accent hover:underline"
                  onClick={() => select("定时")}
                >
                  返回定时任务
                </button>
              )}
              {renderContent()}
            </div>
          )}
        </div>
      </div>
    </dialog>
  );
}
