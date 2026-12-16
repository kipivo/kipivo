import { useEffect, useState } from "react";
import {
  Automations,
  type Candidate,
  type BotView,
  type Info,
  type Package,
  type Server,
} from "../../mygo.gen";
import { PluginPanel } from "./plugin-panel";
import { formatAppError } from "../../lib/app-error";

const sample: Package = {
  files: [
    {
      path: "SKILL.md",
      content:
        "---\nname: weekly-review\ndescription: 将本周进展整理成简短周报\ntriggers: [周报]\n---\n按已完成、风险和下周计划整理用户提供的内容。只使用可核实的信息，缺失时请用户补充。",
    },
  ],
};
const button =
  "inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-line bg-surface px-3 py-1.5 font-medium text-ink transition-colors hover:bg-hover disabled:opacity-50";
const primary =
  "inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-ink px-3 py-1.5 font-medium text-canvas transition-opacity hover:opacity-90 disabled:opacity-50";
const field =
  "min-w-0 rounded-lg border border-line bg-canvas px-2.5 py-1.5 text-xs text-ink outline-none focus:border-ink/40";

export function Integrations({
  bots,
  current,
  kind,
}: {
  bots: BotView[];
  current: string;
  kind: "技能" | "插件" | "MCP";
}) {
  const [id, setId] = useState(current);
  const bot = bots.find((b) => b.id === id) ?? bots[0];
  if (!bot) return null;
  return (
    <div className="space-y-5 text-xs">
      <div className="flex items-center justify-between gap-4 rounded-xl border border-line bg-surface px-4 py-3">
        <span className="font-medium text-ink">配置 Bot</span>
        <select
          aria-label="配置 Bot"
          className={field + " w-44"}
          value={bot.id}
          onChange={(e) => setId(e.target.value)}
        >
          {bots.map((b) => (
            <option key={b.id} value={b.id}>
              {b.name}
            </option>
          ))}
        </select>
      </div>
      {kind === "插件" ? (
        <PluginPanel key={bot.id} bot={bot.id} />
      ) : kind === "MCP" ? (
        <Servers key={bot.id} bot={bot.id} />
      ) : (
        <Skills key={bot.id} bot={bot.id} />
      )}
    </div>
  );
}

async function readPackage(files: File[]): Promise<Package> {
  if (
    !files.length ||
    files.length > 25 ||
    files.reduce((size, file) => size + file.size, 0) > 512 * 1024
  )
    throw Error("skill.invalid_package");
  const first = files[0]!;
  if (files.length === 1 && !first.webkitRelativePath && first.name.endsWith(".json")) {
    const parsed = JSON.parse(await first.text()) as Package;
    if (!Array.isArray(parsed?.files)) throw Error("skill.invalid_package");
    return { files: parsed.files.map(({ path, content }) => ({ path, content })) };
  }
  return {
    files: await Promise.all(
      files.map(async (file) => ({
        path: file.webkitRelativePath.split("/").slice(1).join("/") || file.name,
        content: new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer()),
      })),
    ),
  };
}
function Skills({ bot }: { bot: string }) {
  const [list, setList] = useState<Info[]>([]);
  const [found, setFound] = useState<Candidate[] | null>(null);
  const [review, setReview] = useState<{ info: Info; pkg: Package; previous: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    void Automations.listSkills(bot).then(
      (rows) => {
        if (live) setList(rows ?? []);
      },
      () => {
        if (live) setError("读取技能失败");
      },
    );
    return () => {
      live = false;
    };
  }, [bot]);
  async function act(action: () => Promise<unknown>) {
    setError("");
    setBusy(true);
    try {
      await action();
      setList((await Automations.listSkills(bot)) ?? []);
    } catch (e) {
      setError(formatAppError(e, "无法处理技能，请检查文件格式或重新打开设置。"));
    } finally {
      setBusy(false);
    }
  }
  async function inspect(pkg: Package) {
    setFound(null);
    const info = await Automations.inspectSkill(pkg);
    setReview({ info, pkg, previous: list.find((s) => s.name === info.name)?.version ?? "" });
  }
  function choose(input: HTMLInputElement) {
    const files = Array.from(input.files ?? []);
    input.value = "";
    if (files.length) void act(async () => inspect(await readPackage(files)));
  }
  async function share(s: Info) {
    const data = await Automations.exportSkill(s.name, s.version);
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }),
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = s.name + ".skill.json";
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 30000);
  }
  return (
    <fieldset disabled={busy} className="min-w-0 space-y-3">
      <p className="leading-5 text-secondary">
        输入 /
        选择技能或提示词模板。开启自动匹配后，交互对话可按关键词加载技能，也可让模型根据描述申请读取。定时任务只使用明确指定的命令。
      </p>
      <div className="flex flex-wrap gap-2">
        <label className={primary}>
          导入文件
          <input
            type="file"
            className="sr-only"
            accept=".md,.json"
            onChange={(e) => choose(e.currentTarget)}
          />
        </label>
        <label className={button}>
          导入目录
          <input
            type="file"
            multiple
            ref={(el) => {
              el?.setAttribute("webkitdirectory", "");
            }}
            className="sr-only"
            onChange={(e) => choose(e.currentTarget)}
          />
        </label>
        <label className={button}>
          导入模板
          <input
            className="sr-only"
            type="file"
            accept=".md"
            onChange={(e) => {
              const file = e.currentTarget.files?.[0];
              e.currentTarget.value = "";
              if (file)
                void act(async () => {
                  if (file.size > 65536) throw Error("skill.invalid_package");
                  const content = new TextDecoder("utf-8", { fatal: true }).decode(
                    await file.arrayBuffer(),
                  );
                  await inspect({ files: [{ path: "prompts/" + file.name, content }] });
                });
            }}
          />
        </label>
        <button
          className={button}
          onClick={() =>
            void act(async () => {
              setReview(null);
              setFound((await Automations.discoverPiResources()) ?? []);
            })
          }
        >
          发现本机 Pi 资源
        </button>
        <button className={button} onClick={() => void act(() => inspect(sample))}>
          试用周报示例
        </button>
      </div>
      {error && (
        <p role="alert" className="text-accent">
          {error}
        </p>
      )}
      {found && (
        <section className="space-y-2 rounded-xl border border-line p-3">
          <div className="flex justify-between gap-2">
            <strong>本机资源 · {found.length}</strong>
            <button onClick={() => setFound(null)}>收起</button>
          </div>
          <p className="leading-5 text-secondary">
            查找 ~/.pi/agent/skills、~/.agents/skills 和
            ~/.pi/agent/prompts。只导入审阅过的文本，跳过脚本与符号链接。
          </p>
          {!found.length && <p>没有找到可导入的技能或提示词模板。</p>}
          <div className="max-h-56 overflow-auto">
            {found.map((r) => (
              <button
                className="flex w-full items-center justify-between gap-3 rounded-lg p-2 text-left hover:bg-hover"
                key={r.id}
                onClick={() =>
                  void act(async () => inspect(await Automations.previewPiResource(r.id)))
                }
              >
                <span className="min-w-0">
                  <strong>/{r.info.name}</strong> · {r.info.template ? "模板" : "技能"}
                  <span className="block truncate text-secondary">{r.origin}</span>
                </span>
                <span className="shrink-0">审阅</span>
              </button>
            ))}
          </div>
        </section>
      )}
      {review && (
        <section className="space-y-2 rounded-xl border border-line bg-hover p-3">
          <h3 className="font-medium">
            审阅 /{review.info.name} · {review.pkg.files.length} 个文件
          </h3>
          <p className="leading-5">
            调用时，指令和引用的文本会发送给模型。请核对来源，移除敏感信息。
            {review.previous &&
              review.previous !== review.info.version &&
              "同名命令将被替换，更新后需为每个 Bot 重新启用。"}
          </p>
          <div className="max-h-56 overflow-auto">
            {review.pkg.files.map((f) => (
              <div key={f.path}>
                <strong>{f.path}</strong>
                <pre className="my-2 whitespace-pre-wrap break-all">{f.content}</pre>
              </div>
            ))}
          </div>
          <div className="flex gap-2">
            <button
              className={primary}
              disabled={review.previous === review.info.version}
              onClick={() =>
                void act(async () => {
                  await Automations.installSkill(review.pkg, review.previous);
                  setReview(null);
                })
              }
            >
              {review.previous === review.info.version
                ? "版本相同"
                : review.previous
                  ? "确认更新"
                  : "确认安装"}
            </button>
            <button className={button} onClick={() => setReview(null)}>
              取消
            </button>
          </div>
        </section>
      )}
      {list.map((s) => (
        <section className="space-y-2 rounded-xl border border-line p-3" key={s.name}>
          <div className="flex justify-between gap-2">
            <strong className="truncate">
              /{s.name} {s.hint}
            </strong>
            <span className="ml-auto shrink-0 text-secondary">
              {s.builtin ? "内置 · " : ""}
              {s.template ? "提示词模板" : "技能"}
            </span>
            <span className="font-mono text-secondary">{s.version.slice(0, 8)}</span>
          </div>
          <p className="break-words text-secondary">{s.description}</p>
          {!!s.triggers?.length && <p>匹配词 · {s.triggers.join("、")}</p>}
          <div className="flex flex-wrap items-center gap-3">
            <label>
              <input
                type="checkbox"
                aria-label={"启用 /" + s.name}
                checked={s.enabled}
                onChange={(e) =>
                  void act(() =>
                    Automations.bindSkill(bot, s.name, s.version, e.target.checked, false),
                  )
                }
              />{" "}
              启用
            </label>
            {!s.manualOnly && (
              <label>
                <input
                  type="checkbox"
                  checked={s.automatic}
                  disabled={!s.enabled}
                  onChange={(e) =>
                    void act(() =>
                      Automations.bindSkill(bot, s.name, s.version, true, e.target.checked),
                    )
                  }
                />{" "}
                自动匹配
              </label>
            )}
            <button
              className="ml-auto"
              onClick={() =>
                void act(async () => inspect(await Automations.exportSkill(s.name, s.version)))
              }
            >
              查看
            </button>
            <button onClick={() => void act(() => share(s))}>导出分享包</button>
            <button
              onClick={() => {
                if (window.confirm("为所有 Bot 移除 /" + s.name + "？"))
                  void act(() => Automations.removeSkill(s.name, s.version));
              }}
            >
              移除
            </button>
          </div>
        </section>
      ))}
      {!list.length && !review && (
        <p className="rounded-xl border border-dashed border-line p-4 text-secondary">
          还没有安装技能。目录中可附带 references、templates 或 assets 下的文本文件，最多 25
          个文件，共 256 KB。请先移除脚本。
        </p>
      )}
    </fieldset>
  );
}
function Servers({ bot }: { bot: string }) {
  const [servers, setServers] = useState<Server[]>([]);
  const [endpoint, setEndpoint] = useState("");
  const [label, setLabel] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    void Automations.listServers(bot).then(
      (rows) => {
        if (live) setServers(rows ?? []);
      },
      () => {
        if (live) setError("读取 MCP 服务失败");
      },
    );
    return () => {
      live = false;
    };
  }, [bot]);
  async function act(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await action();
      setServers((await Automations.listServers(bot)) ?? []);
    } catch {
      setError("无法连接或更新服务，请检查本机 HTTP 地址及工具列表。");
    } finally {
      setBusy(false);
    }
  }
  return (
    <fieldset disabled={busy} className="space-y-3">
      <p className="leading-5 text-secondary">
        仅连接可信的本机 Streamable HTTP
        服务。发现工具后需手动启用，工具描述会发送给模型。重新发现会取消启用。
      </p>
      <div className="flex flex-wrap gap-2">
        <input
          className={field}
          placeholder="服务名称"
          aria-label="服务名称"
          value={label}
          onChange={(e) => setLabel(e.target.value)}
        />
        <input
          className={field + " flex-1"}
          placeholder="http://127.0.0.1:8000/mcp"
          aria-label="MCP 地址"
          value={endpoint}
          onChange={(e) => setEndpoint(e.target.value)}
        />
        <button
          className={primary}
          disabled={!label.trim() || !endpoint.trim()}
          onClick={() =>
            void act(async () => {
              await Automations.addServer(bot, label.trim(), endpoint.trim());
              setEndpoint("");
              setLabel("");
            })
          }
        >
          发现工具
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      {servers.map((s) => (
        <article key={s.id} className="space-y-2 break-all rounded-xl border border-line p-3">
          <div className="flex gap-3">
            <strong className="mr-auto">{s.label}</strong>
            <label>
              <input
                type="checkbox"
                aria-label={"启用 " + s.label}
                checked={s.enabled}
                onChange={(e) =>
                  void act(() => Automations.configureServer(bot, s.id, e.target.checked, false))
                }
              />{" "}
              启用
            </label>
            <button
              onClick={() => void act(() => Automations.configureServer(bot, s.id, false, true))}
            >
              移除
            </button>
          </div>
          <p className="text-secondary">{s.endpoint}</p>
          <p>{s.methods.join(" · ")}</p>
        </article>
      ))}
    </fieldset>
  );
}
