import { useEffect, useState } from "react";
import { isMyGo } from "mygo-runtime";
import { SettingsCard, SettingsSection, uiButton, uiField } from "@kipivo/ui";
import { Providers, type SearchSettingsView } from "../../mygo.gen";
import { useLatestRead } from "../../lib/useLatestRead";
import { formatAppError } from "../../lib/app-error";

const engines = [
  ["duckduckgo", "DuckDuckGo"],
  ["bing", "必应 Bing"],
  ["brave", "Brave Search"],
  ["tavily", "Tavily"],
  ["searxng", "SearXNG"],
] as const;

const field = `${uiField} w-full`;
const emptyKeys = { braveKey: "", tavilyKey: "", removeBraveKey: false, removeTavilyKey: false };

export function WebSearchSettings() {
  const [expanded, setExpanded] = useState(false);
  const [savedSource, setSavedSource] = useState<SearchSettingsView>();
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState("");
  const check = useLatestRead();
  const [config, setConfig] = useState<SearchSettingsView>();
  const [keys, setKeys] = useState(emptyKeys);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!isMyGo()) return;
    let active = true;
    void Providers.getSearchSettings().then(
      (data) => {
        if (active) {
          setConfig(data);
          setSavedSource(data);
        }
      },
      (error) => {
        if (active) setMessage(formatAppError(error, "无法读取搜索设置。"));
      },
    );
    return () => {
      active = false;
    };
  }, []);

  if (!config || !savedSource) {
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

  const sourceLabel = (id: string) => label(id, engines.find(([key]) => key === id)?.[1] ?? id);
  const savedPrimary = savedSource.primary;
  async function testSource() {
    if (testing || busy) return;
    const signal = check.start();
    setTestResult("");
    setTesting(true);
    try {
      const count = await Providers.checkSearchSource.with({ signal })(savedPrimary);
      if (!signal.aborted)
        setTestResult(`${sourceLabel(savedPrimary)} 返回了 ${count} 条有效结果。`);
    } catch (err) {
      if (!signal.aborted) {
        setTestResult(formatAppError(err, "测试失败，请检查网络或更换搜索源。"));
        setExpanded(true);
      }
    } finally {
      if (!signal.aborted) setTesting(false);
    }
  }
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
      setSavedSource(saved);
      setTestResult("");
      setKeys(emptyKeys);
      setMessage("搜索设置已保存，下次搜索生效。");
    } catch (error) {
      setMessage(formatAppError(error, "保存失败，请检查搜索设置和密钥。"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-3">
      <SettingsCard>
        <div className="space-y-2 px-4 py-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0">
              <p className="font-medium">搜索源 · {sourceLabel(savedPrimary)}</p>
              <p className="mt-1 text-[11px] text-secondary">
                {savedSource.fallback === "none"
                  ? "已关闭备用源"
                  : savedSource.fallback === "auto"
                    ? "自动选择备用源"
                    : "备用源 · " + sourceLabel(savedSource.fallback)}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                className={uiButton.secondary}
                disabled={busy || testing}
                onClick={() => void testSource()}
              >
                {testing ? "测试中…" : "测试搜索源"}
              </button>
              <button
                type="button"
                className={uiButton.secondary}
                aria-expanded={expanded}
                onClick={() => setExpanded(!expanded)}
              >
                {expanded ? "收起" : "更换搜索源"}
              </button>
            </div>
          </div>
          <p className="text-[11px] text-secondary">
            测试仅向已保存的首选搜索源发送「RFC 9110」，不调用模型。
          </p>
          {testResult && <output className="block text-xs">{testResult}</output>}
        </div>
      </SettingsCard>
      <form
        hidden={!expanded}
        className="space-y-6 text-xs text-ink"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
        onChange={() => setMessage("")}
      >
        <fieldset disabled={busy || testing} className="min-w-0 space-y-4">
          <SettingsSection title="搜索源">
            <SettingsCard>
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
            </SettingsCard>
          </SettingsSection>

          {showCredentials && (
            <SettingsSection title="服务凭证与实例">
              <SettingsCard>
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
              </SettingsCard>
            </SettingsSection>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-[11px] text-secondary">
              搜索词会发送至所选服务。更换搜索源后，已有联网定时任务需重新审核。
            </p>
            <div className="flex items-center gap-3">
              {message && <output className="text-[11px] text-secondary">{message}</output>}
              <button type="submit" className={uiButton.primary}>
                {busy ? "保存中…" : "保存搜索设置"}
              </button>
            </div>
          </div>
        </fieldset>
      </form>
    </div>
  );
}
