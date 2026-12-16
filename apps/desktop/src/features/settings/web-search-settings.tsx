import { useEffect, useState } from "react";
import { isMyGo } from "mygo-runtime";
import { Providers, type SearchSettingsView } from "../../mygo.gen";
import { formatAppError } from "../../lib/app-error";

const engines = [
  ["duckduckgo", "DuckDuckGo"],
  ["brave", "Brave Search"],
  ["tavily", "Tavily"],
  ["searxng", "SearXNG"],
] as const;
const field =
  "w-full rounded-lg border border-line bg-canvas px-3 py-2 text-sm text-ink disabled:opacity-60";
const emptyKeys = { braveKey: "", tavilyKey: "", removeBraveKey: false, removeTavilyKey: false };

export function WebSearchSettings() {
  const [config, setConfig] = useState<SearchSettingsView>();
  const [keys, setKeys] = useState(emptyKeys);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!isMyGo()) return;
    let active = true;
    void Providers.getSearchSettings().then(
      (data) => {
        if (active) setConfig(data);
      },
      (error) => {
        if (active) setMessage(formatAppError(error, "无法读取搜索设置。"));
      },
    );
    return () => {
      active = false;
    };
  }, []);
  if (!config)
    return (
      <output className="text-sm text-secondary">
        {isMyGo() ? message || "正在读取搜索设置…" : "请在桌面应用中管理搜索源。"}
      </output>
    );
  const { primary, fallback, searxUrl, customDuckDuckGo } = config;
  const automatic =
    primary === "duckduckgo"
      ? customDuckDuckGo
        ? "自定义地址不回退"
        : "DuckDuckGo Lite"
      : customDuckDuckGo
        ? "自定义搜索地址"
        : "DuckDuckGo";
  const uses = (engine: string) => primary === engine || fallback === engine;
  const label = (id: string, name: string) =>
    id === "duckduckgo" && customDuckDuckGo ? "自定义搜索地址" : name;
  async function save() {
    if (busy) return;
    setBusy(true);
    setMessage("");
    try {
      const saved = await Providers.saveSearchSettings({
        primary,
        fallback,
        searxUrl,
        ...keys,
        removeBraveKey: !uses("brave") && keys.removeBraveKey,
        removeTavilyKey: !uses("tavily") && keys.removeTavilyKey,
      });
      setConfig(saved);
      setKeys(emptyKeys);
      setMessage("搜索设置已保存，下次搜索生效。");
    } catch (error) {
      setMessage(formatAppError(error, "保存失败，请检查搜索设置和密钥。"));
    } finally {
      setBusy(false);
    }
  }
  return (
    <form
      className="space-y-4 text-sm text-ink"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
      onChange={() => setMessage("")}
    >
      <p className="text-xs leading-relaxed text-secondary">
        当前账号的所有 Bot 共用搜索源。聊天默认允许搜索和读取公开网页，定时任务需在「Bot
        管理」单独授权。模型需支持工具调用。
      </p>
      <fieldset disabled={busy} className="space-y-4">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="space-y-1.5">
            <span>首选搜索源</span>
            <select
              className={field}
              value={primary}
              onChange={(event) =>
                setConfig({
                  ...config,
                  primary: event.target.value,
                  fallback: event.target.value === fallback ? "auto" : fallback,
                })
              }
            >
              {engines.map(([id, name]) => (
                <option key={id} value={id}>
                  {label(id, name)}
                </option>
              ))}
            </select>
          </label>
          <label className="space-y-1.5">
            <span>备用搜索源</span>
            <select
              className={field}
              value={fallback}
              onChange={(event) => setConfig({ ...config, fallback: event.target.value })}
            >
              <option value="auto">自动（{automatic}）</option>
              {engines
                .filter(([id]) => id !== primary)
                .map(([id, name]) => (
                  <option key={id} value={id}>
                    {label(id, name)}
                  </option>
                ))}
              <option value="none">不使用备用源</option>
            </select>
          </label>
        </div>
        <p className="text-xs leading-relaxed text-secondary">
          搜索失败或没有可用结果时，同一搜索词会发送到备用源一次。付费服务可能计费。读取网页会直接访问目标站点，结果将返回模型。
        </p>
        {customDuckDuckGo && (
          <p className="text-xs text-secondary">
            当前环境通过 KIPIVO_SEARCH_ENDPOINT 指定了自定义搜索地址。
          </p>
        )}
        {(uses("searxng") || config.searxUrl) && (
          <label className="block space-y-1.5">
            <span>SearXNG 实例地址</span>
            <input
              type="url"
              required={uses("searxng")}
              className={field}
              value={searxUrl}
              placeholder="https://search.example.org/search"
              onChange={(e) => setConfig({ ...config, searxUrl: e.target.value })}
            />
            <span className="block text-xs text-secondary">
              仅支持公开 HTTPS 实例，请确认已启用 JSON 格式。
            </span>
          </label>
        )}
        {(["brave", "tavily"] as const).map((id) => {
          const isBrave = id === "brave";
          const name = isBrave ? "Brave Search" : "Tavily";
          const saved = isBrave ? config.hasBraveKey : config.hasTavilyKey;
          const key = isBrave ? "braveKey" : "tavilyKey";
          const remove = isBrave ? "removeBraveKey" : "removeTavilyKey";
          if (!uses(id) && !saved && !keys[key]) return null;
          return (
            <div key={id} className="space-y-2">
              <label className="block space-y-1.5">
                <span>{name} API Key</span>
                <input
                  type="password"
                  className={field}
                  autoComplete="new-password"
                  required={uses(id) && !saved}
                  disabled={!uses(id) && keys[remove]}
                  value={keys[key]}
                  placeholder={saved ? "已保存，留空保留原密钥" : "输入 API Key"}
                  onChange={(e) => setKeys({ ...keys, [key]: e.target.value })}
                />
              </label>
              {saved && !uses(id) && (
                <label className="flex items-center gap-2 text-xs text-secondary">
                  <input
                    type="checkbox"
                    checked={keys[remove]}
                    onChange={(e) => setKeys({ ...keys, [remove]: e.target.checked, [key]: "" })}
                  />
                  删除已保存的 {name} 密钥
                </label>
              )}
            </div>
          );
        })}
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="submit"
            className="rounded-lg bg-ink px-3 py-2 text-xs font-medium text-canvas disabled:opacity-60"
          >
            {busy ? "保存中…" : "保存搜索设置"}
          </button>
          <output className="text-xs text-secondary">{message}</output>
        </div>
      </fieldset>
    </form>
  );
}
