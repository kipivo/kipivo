import { Box, CircleUserRound, Database, Plug, Search, SlidersHorizontal, X } from "lucide-react";
import { useEffect, useMemo, useState, type ComponentType } from "react";
import type { Panel, Workspace } from "../../app/controller.js";
import { localSetupKeywords, settingResults } from "../../app/setting-search.js";
import { Dialog } from "../../components/dialog.js";
import { Account } from "./account.js";
import { Access } from "./settings-access.js";
import { DataPrivacy } from "./settings-data.js";
import { filterDesktopSettingsItems } from "./settings-group.js";
import { Models } from "./settings-models.js";
import { Appearance } from "./settings-preferences.js";
import { LocalTools } from "./settings-tools.js";

type SettingsPanel = Exclude<Panel, "access">;

const PANEL_VIEWS: Record<Panel, ComponentType<{ app: Workspace }>> = {
  account: Account,
  appearance: Appearance,
  models: Models,
  agent: LocalTools,
  data: DataPrivacy,
  access: Access,
};

export function Settings({ app }: { app: Workspace }) {
  const { panel, busy, t, openPanel, failure } = app;
  const [query, setQuery] = useState("");

  useEffect(() => {
    if (!panel) setQuery("");
  }, [panel]);

  const navItems = useMemo(
    () =>
      [
        {
          key: "account" as SettingsPanel,
          group: t.groupAccount,
          label: t.account,
          Icon: CircleUserRound,
          keywords: [
            "account",
            "login",
            "sign in",
            "device",
            "email",
            "web search",
            "deepseek",
            "账号",
            "登录",
            "设备",
            "退出",
            "网页搜索",
            "DeepSeek",
          ],
        },
        {
          key: "appearance" as SettingsPanel,
          group: t.groupAccount,
          label: t.appearance,
          Icon: SlidersHorizontal,
          keywords: [
            "language",
            "theme",
            "dark",
            "light",
            "shortcut",
            "shell",
            "font",
            "instructions",
            "语言",
            "主题",
            "深色",
            "快捷键",
            "终端",
            "字号",
            "提示词",
          ],
        },
        {
          key: "models" as SettingsPanel,
          group: t.groupComputer,
          label: t.models,
          Icon: Box,
          keywords: [
            "model",
            "default",
            "api",
            "key",
            "openai",
            "anthropic",
            "gemini",
            "endpoint",
            "context",
            "模型",
            "默认",
            "密钥",
            "接口",
            "连接",
          ],
        },
        {
          key: "agent" as SettingsPanel,
          group: t.groupComputer,
          label: t.localTools,
          Icon: Plug,
          keywords: [
            "cli",
            "codex",
            "pi",
            "acp",
            "claude",
            "executable",
            "可执行文件",
            "external",
            "agent",
            "path",
            "bin",
            "search",
            "工具",
            "命令行",
            "外部",
            "智能体",
            "搜索目录",
            "路径",
          ],
        },
        {
          key: "data" as SettingsPanel,
          group: t.groupComputer,
          label: t.dataPrivacy,
          Icon: Database,
          keywords: [
            "storage",
            "export",
            "import",
            "history",
            "reset",
            "folder",
            "存储",
            "导出",
            "导入",
            "历史",
            "重置",
            "目录",
            ...localSetupKeywords,
          ],
        },
      ] as const,
    [t],
  );

  const filteredItems = useMemo(
    () => filterDesktopSettingsItems(navItems, query),
    [navItems, query],
  );

  const matches = settingResults(t, query).filter((item) => item.target);
  useEffect(() => {
    if (!app.settingTarget || !panel) return;
    const dialog = document.querySelector("dialog.split-dialog");
    if (!dialog) return;
    let hit: HTMLElement | null = null;
    const observe = new MutationObserver(find);
    function find() {
      hit =
        dialog?.querySelector<HTMLElement>('[data-setting="' + app.settingTarget + '"]') ?? null;
      if (hit) {
        observe.disconnect();
        hit.classList.add("search-focus");
        hit.scrollIntoView({ block: "center" });
      }
    }
    observe.observe(dialog, { childList: true, subtree: true });
    find();
    return () => {
      observe.disconnect();
      hit?.classList.remove("search-focus");
    };
  }, [app.settingTarget, panel]);
  if (!panel) return null;
  const isAccess = panel === "access";
  const login = !!app.state.account.code;
  const activeItem = navItems.find((item) => item.key === panel);
  const ActivePanelView = PANEL_VIEWS[panel];

  const sidebar = !isAccess ? (
    <>
      <div className="settings-search-wrap">
        <div className="settings-search">
          <Search />
          <input
            type="search"
            value={query}
            aria-label={t.searchSettings}
            placeholder={t.searchSettings}
            disabled={login}
            onChange={(e) => {
              const next = e.target.value;
              setQuery(next);
              if (!next.trim() || busy || login) return;
              const matches = filterDesktopSettingsItems(navItems, next);
              if (matches.length > 0 && !matches.some((item) => item.key === panel)) {
                openPanel(matches[0]!.key);
              }
            }}
            onKeyDown={(e) => {
              if (
                e.key === "Enter" &&
                matches[0] &&
                !busy &&
                !login &&
                !e.nativeEvent.isComposing
              ) {
                e.preventDefault();
                openPanel(matches[0].panel, matches[0].target);
              }
              if (e.key === "Escape" && query) {
                e.preventDefault();
                e.stopPropagation();
                setQuery("");
              }
            }}
          />
          {query && (
            <button
              type="button"
              className="icon small"
              aria-label={t.clear}
              onClick={() => setQuery("")}
            >
              <X />
            </button>
          )}
        </div>
      </div>

      {matches.length > 0 && (
        <div className="settings-hits">
          {matches.map((item) => (
            <button
              key={item.target}
              type="button"
              disabled={busy || login}
              aria-pressed={app.settingTarget === item.target}
              onClick={() => openPanel(item.panel, item.target)}
            >
              {item.label}
            </button>
          ))}
        </div>
      )}
      {filteredItems.length === 0 && !matches.length ? (
        <p className="settings-empty">{t.noMatchingSettings}</p>
      ) : (
        <div className="settings-nav">
          {filteredItems.map((item, index) => {
            const Icon = item.Icon;
            const showGroup = filteredItems[index - 1]?.group !== item.group;
            return (
              <div key={item.key} className="settings-nav-item">
                {showGroup && <div className="settings-nav-group">{item.group}</div>}
                <button
                  type="button"
                  className="settings-nav-btn"
                  data-panel={item.key}
                  aria-pressed={panel === item.key}
                  disabled={busy || login}
                  onClick={() => openPanel(item.key)}
                >
                  <Icon />
                  <span>{item.label}</span>
                </button>
              </div>
            );
          })}
        </div>
      )}
    </>
  ) : undefined;

  return (
    <Dialog
      title={isAccess ? t.rights : t.settings}
      sectionTitle={isAccess ? undefined : (activeItem?.label ?? t.settings)}
      closeLabel={t.close}
      sidebar={sidebar}
      close={() => (login ? void app.cancelLogin() : openPanel())}
      compact={isAccess}
      locked={busy && !login}
    >
      <div className="modal-body">
        <ActivePanelView app={app} />
        {failure && panel !== "account" && (
          <div className="error" role="alert">
            {failure}
          </div>
        )}
      </div>
    </Dialog>
  );
}
