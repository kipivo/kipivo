import { useEffect, useState } from "react";
import { SettingsCard, SettingsSection, uiButton, uiField } from "@kipivo/ui";
import { ChevronDown } from "@kipivo/ui/icons";
import { Automations, type PluginInfo } from "../../mygo.gen";
import { formatAppError } from "../../lib/app-error";

const example = `import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

export default function (pi: ExtensionAPI) {
  pi.registerTool({
    name: "text_stats",
    label: "文本统计",
    description: "统计一段文本的 Unicode 码点数，包含空格和标点。",
    parameters: Type.Object({ text: Type.String() }),
    async execute(_id, { text }) {
      const count = Array.from(text).length;
      return { content: [{ type: "text", text: String(count) }], details: { count } };
    },
  });
}`;

function ToolList({ plugin }: { plugin: PluginInfo }) {
  const [openTool, setOpenTool] = useState<string | null>(null);
  return (
    <ul className="space-y-1.5">
      {plugin.tools.map((tool) => {
        const isOpen = openTool === tool.name;
        return (
          <li key={tool.name} className="wrap-anywhere rounded-lg border border-line bg-canvas">
            <button
              type="button"
              aria-expanded={isOpen}
              className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs transition-colors hover:bg-hover"
              onClick={() => setOpenTool(isOpen ? null : tool.name)}
            >
              <ChevronDown
                size={13}
                className={`shrink-0 text-secondary transition-transform ${isOpen ? "rotate-180" : ""}`}
              />
              <code className="font-mono text-ink">{tool.name}</code>
              <span className="min-w-0 flex-1 truncate text-secondary">{tool.description}</span>
            </button>
            {isOpen && (
              <pre className="max-h-36 overflow-auto border-t border-line px-3 py-2 font-mono text-[11px] whitespace-pre-wrap text-secondary">
                {JSON.stringify(JSON.parse(tool.schema), null, 2)}
              </pre>
            )}
          </li>
        );
      })}
    </ul>
  );
}

interface Draft {
  name: string;
  source: string;
  review?: { info: PluginInfo; previous: string };
}

export function PluginPanel({ bot }: { bot: string }) {
  const [plugins, setPlugins] = useState<PluginInfo[]>([]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    void Automations.listPlugins(bot)
      .then(
        (rows) => {
          if (live) setPlugins(rows ?? []);
        },
        () => {
          if (live) setError("读取插件失败，请重新打开设置。");
        },
      )
      .finally(() => {
        if (live) setBusy(false);
      });
    return () => {
      live = false;
    };
  }, [bot]);
  async function act(action: () => Promise<void>, refresh = false) {
    setBusy(true);
    setError("");
    try {
      await action();
      if (refresh) setPlugins((await Automations.listPlugins(bot)) ?? []);
    } catch (e) {
      setError(formatAppError(e, "无法处理插件，请重新打开设置。"));
      if (refresh) {
        setDraft((current) => current && { ...current, review: undefined });
        try {
          setPlugins((await Automations.listPlugins(bot)) ?? []);
        } catch {
          setPlugins([]);
        }
      }
    } finally {
      setBusy(false);
    }
  }
  async function choose(file: File) {
    if (!/\.(js|ts)$/i.test(file.name) || file.size > 128 * 1024)
      throw Error("plugin.invalid_input");
    let source: string;
    try {
      source = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
    } catch {
      throw Error("plugin.invalid_input");
    }
    setDraft({ name: file.name.replace(/\.(js|ts)$/i, ""), source });
  }
  const review = draft?.review;
  return (
    <fieldset disabled={busy} className="min-w-0 space-y-5 text-xs">
      <p className="leading-relaxed text-secondary">
        导入使用 <code className="font-mono text-ink">pi.registerTool()</code> 的单文件插件（.ts 或
        .js，最多 128 KiB）。插件在本机隔离运行，只接收工具参数和调用 ID，无法访问网络或本机文件。
      </p>
      {!draft && (
        <div className="flex flex-wrap gap-2">
          <label className={uiButton.primary + " cursor-pointer"}>
            导入插件
            <input
              className="sr-only"
              type="file"
              accept=".ts,.js"
              onChange={(e) => {
                const file = e.currentTarget.files?.[0];
                e.currentTarget.value = "";
                if (file) void act(() => choose(file));
              }}
            />
          </label>
          <button
            type="button"
            className={uiButton.secondary}
            onClick={() => {
              setError("");
              setDraft({ name: "", source: "" });
            }}
          >
            粘贴源码
          </button>
          <button
            type="button"
            className={uiButton.secondary}
            onClick={() => {
              setError("");
              setDraft({ name: "text-stats", source: example });
            }}
          >
            试用文本统计示例
          </button>
        </div>
      )}
      {error && (
        <p className="rounded-xl bg-hover px-3.5 py-2.5 text-accent" role="alert">
          {error}
        </p>
      )}
      {draft && (
        <SettingsSection
          title={review ? `检查工具 · ${review.info.version.slice(0, 8)}` : "编辑插件"}
        >
          <SettingsCard>
            <div className="space-y-3 px-4 py-3">
              <input
                aria-label="插件名称"
                maxLength={64}
                placeholder="插件名称，如 text-stats"
                className={uiField}
                readOnly={!!review}
                value={draft.name}
                onChange={(e) => setDraft({ name: e.target.value, source: draft.source })}
              />
              <textarea
                aria-label="插件源码"
                placeholder="粘贴 JavaScript 或 TypeScript 代码"
                spellCheck={false}
                rows={9}
                className={uiField + " font-mono"}
                readOnly={!!review}
                value={draft.source}
                onChange={(e) => setDraft({ name: draft.name, source: e.target.value })}
              />
              {review && (
                <div className="space-y-2.5 pt-1">
                  <ToolList plugin={review.info} />
                  <p className="text-[11px] leading-relaxed text-secondary">
                    启用后，工具描述和参数定义会发送给模型。调用需授权，结果会返回模型。请核对源码及工具说明。
                    {review.previous
                      ? "更新会为所有 Bot 停用该插件，需要重新启用。"
                      : "安装后默认停用。"}
                  </p>
                </div>
              )}
              <div className="flex flex-wrap gap-2 pt-1">
                {review ? (
                  <>
                    <button
                      type="button"
                      className={uiButton.primary}
                      disabled={review.previous === review.info.version}
                      onClick={() =>
                        void act(async () => {
                          await Automations.installPlugin(
                            draft.name,
                            draft.source,
                            review.info.version,
                            review.previous,
                          );
                          setDraft(null);
                        }, true)
                      }
                    >
                      {review.previous === review.info.version
                        ? "版本相同"
                        : review.previous
                          ? "确认更新"
                          : "确认安装"}
                    </button>
                    <button
                      type="button"
                      className={uiButton.secondary}
                      onClick={() => setDraft({ ...draft, review: undefined })}
                    >
                      继续编辑
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    className={uiButton.primary}
                    disabled={!draft.name || !draft.source}
                    onClick={() =>
                      void act(async () => {
                        const info = await Automations.inspectPlugin(draft.name, draft.source);
                        const previous = plugins.find((p) => p.name === draft.name)?.version ?? "";
                        setDraft({ ...draft, review: { info, previous } });
                      })
                    }
                  >
                    检查插件
                  </button>
                )}
                <button
                  type="button"
                  className={uiButton.secondary}
                  onClick={() => {
                    setDraft(null);
                    setError("");
                  }}
                >
                  取消
                </button>
              </div>
            </div>
          </SettingsCard>
        </SettingsSection>
      )}
      {!draft && plugins.length > 0 && (
        <SettingsSection title="已安装插件">
          <SettingsCard>
            {plugins.map((p) => (
              <div key={p.name} className="space-y-3 px-4 py-3">
                <div className="flex items-center gap-2">
                  <strong className="truncate font-medium text-ink">{p.name}</strong>
                  <code className="font-mono text-[11px] text-secondary">
                    {p.version.slice(0, 8)}
                  </code>
                  <label className="ml-auto flex shrink-0 cursor-pointer items-center gap-1.5 text-ink">
                    <input
                      type="checkbox"
                      className="accent-accent"
                      aria-label={"启用 " + p.name}
                      checked={p.enabled}
                      onChange={() =>
                        void act(
                          () => Automations.bindPlugin(bot, p.name, p.version, !p.enabled),
                          true,
                        )
                      }
                    />
                    启用
                  </label>
                </div>
                <ToolList plugin={p} />
                <div className="flex gap-2">
                  <button
                    type="button"
                    className={uiButton.secondary}
                    onClick={() =>
                      void act(async () =>
                        setDraft({
                          name: p.name,
                          source: await Automations.pluginSource(p.name, p.version),
                        }),
                      )
                    }
                  >
                    查看源码
                  </button>
                  <button
                    type="button"
                    className={uiButton.danger}
                    onClick={() => {
                      if (window.confirm("从所有 Bot 移除插件 " + p.name + "？"))
                        void act(() => Automations.removePlugin(p.name, p.version), true);
                    }}
                  >
                    卸载
                  </button>
                </div>
              </div>
            ))}
          </SettingsCard>
        </SettingsSection>
      )}
      {!busy && !draft && !error && plugins.length === 0 && (
        <p className="rounded-xl border border-line bg-canvas px-4 py-4 text-center text-secondary">
          尚未安装插件。试用示例后，为当前 Bot 启用，再在聊天中要求统计字符数。
        </p>
      )}
    </fieldset>
  );
}
