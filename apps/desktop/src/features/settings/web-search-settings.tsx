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
  "w-full rounded-lg border border-line bg-canvas px-3 py-1.5 text-xs text-ink outline-none transition-colors focus:border-ink/40 disabled:opacity-60";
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

  if (!config) {
    return (
      <output className="block rounded-xl border border-line bg-surface px-4 py-3 text-xs text-secondary">
        {isMyGo() ? message || "正在读取搜索设置…" : "请在桌面应用中管理搜索源。"}
      </output>
    );
  }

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
  const showCredentials =
    uses("searxng") ||
    !!config.searxUrl ||
    uses("brave") ||
    config.hasBraveKey ||
    !!keys.braveKey ||
    uses("tavily") ||
    config.hasTavilyKey ||
    !!keys.tavilyKey;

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
      className="space-y-6 text-xs text-ink"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
      onChange={() => setMessage("")}
    >
      <fieldset disabled={busy} className="space-y-6">
        <section aria-label="搜索源" className="space-y-2.5">
          <h3 className="text-xs font-medium text-secondary">搜索源</h3>
          <div className="divide-y divide-line rounded-xl border border-line bg-surface">
            <div className="flex flex-wrap items-center justify-between gap-4 px-4 py-3">
              <div className="min-w-0">
                <label htmlFor="search-primary" className="font-medium text-ink">
                  首选搜索源
                </label>
                <p className="mt-0.5 text-[11px] text-secondary">
                  当前账号所有 Bot 共用，模型需支持工具调用
                </p>
              </div>
              <select
                id="search-primary"
                aria-label="首选搜索源"
                className={field + " w-44 shrink-0"}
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
            </div>

            <div className="flex flex-wrap items-center justify-between gap-4 px-4 py-3">
              <div className="min-w-0">
                <label htmlFor="search-fallback" className="font-medium text-ink">
                  备用搜索源
                </label>
                <p className="mt-0.5 text-[11px] text-secondary">
                  首选失败或无结果时自动回退一次，付费服务可能计费
                </p>
              </div>
              <select
                id="search-fallback"
                aria-label="备用搜索源"
                className={field + " w-44 shrink-0"}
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
            </div>

            {customDuckDuckGo && (
              <div className="px-4 py-2.5 text-[11px] text-secondary">
                当前环境通过 <code className="font-mono">KIPIVO_SEARCH_ENDPOINT</code>{" "}
                指定了自定义搜索地址。
              </div>
            )}
          </div>
        </section>

        {showCredentials && (
          <section aria-label="服务凭证与实例" className="space-y-2.5">
            <h3 className="text-xs font-medium text-secondary">服务凭证与实例</h3>
            <div className="divide-y divide-line rounded-xl border border-line bg-surface">
              {(uses("searxng") || config.searxUrl) && (
                <div className="space-y-2 px-4 py-3">
                  <label className="block space-y-1.5">
                    <span className="font-medium text-ink">SearXNG 实例地址</span>
                    <input
                      type="url"
                      required={uses("searxng")}
                      className={field}
                      value={searxUrl}
                      placeholder="https://search.example.org/search"
                      onChange={(e) => setConfig({ ...config, searxUrl: e.target.value })}
                    />
                  </label>
                  <p className="text-[11px] text-secondary">
                    仅支持公开 HTTPS 实例，请确认已启用 JSON 格式。
                  </p>
                </div>
              )}

              {(["brave", "tavily"] as const).map((id) => {
                const isBrave = id === "brave";
                const name = isBrave ? "Brave Search" : "Tavily";
                const saved = isBrave ? config.hasBraveKey : config.hasTavilyKey;
                const key = isBrave ? "braveKey" : "tavilyKey";
                const remove = isBrave ? "removeBraveKey" : "removeTavilyKey";
                if (!uses(id) && !saved && !keys[key]) return null;
                return (
                  <div key={id} className="space-y-2 px-4 py-3">
                    <label className="block space-y-1.5">
                      <span className="font-medium text-ink">{name} API Key</span>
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
                      <label className="flex items-center gap-2 text-[11px] text-secondary">
                        <input
                          type="checkbox"
                          className="accent-accent"
                          checked={keys[remove]}
                          onChange={(e) =>
                            setKeys({ ...keys, [remove]: e.target.checked, [key]: "" })
                          }
                        />
                        删除已保存的 {name} 密钥
                      </label>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-[11px] text-secondary">
            聊天默认允许搜索公开网页；定时任务需在「Bot 管理」单独授权。
          </p>
          <div className="flex items-center gap-3">
            {message && <output className="text-[11px] text-secondary">{message}</output>}
            <button
              type="submit"
              className="shrink-0 rounded-lg bg-ink px-4 py-1.5 text-xs font-medium text-canvas transition-opacity hover:opacity-90 disabled:opacity-50"
            >
              {busy ? "保存中…" : "保存搜索设置"}
            </button>
          </div>
        </div>
      </fieldset>
    </form>
  );
}
