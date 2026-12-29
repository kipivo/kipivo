import { Bot as BotIcon, Plus, Send, Trash2, Users } from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import type { Workspace } from "../../app/controller.js";
import { Desktop, type Bot, type BotRoomResult } from "../../bindings.gen.js";
import { SettingsGroup } from "./settings-group.js";

export function BotManager({ app }: { app: Workspace }) {
  const { state, locale, busy } = app;
  const zh = locale === "zh-CN";
  const [bots, setBots] = useState<Bot[]>([]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const [role, setRole] = useState("");
  const [modelId, setModelId] = useState("");
  const [allowWebSearch, setAllowWebSearch] = useState(true);
  const [channelType, setChannelType] = useState<"" | "telegram" | "feishu" | "discord">("");
  const [roomPrompt, setRoomPrompt] = useState("");
  const [roomRunning, setRoomRunning] = useState(false);
  const [roomHistory, setRoomHistory] = useState<BotRoomResult[]>([]);
  const [errMsg, setErrMsg] = useState("");

  const refresh = useCallback(async () => {
    if (!state) return;
    setLoading(true);
    try {
      const list = await Desktop.bots(state.revision, { action: "list", allowWebSearch: false });
      const items = list ?? [];
      setBots(items);
      setSelectedIds((prev) =>
        prev.length ? prev.filter((id) => items.some((b) => b.id === id)) : items.map((b) => b.id),
      );
    } catch {
      setErrMsg(zh ? "加载 Bot 列表失败" : "Failed to load bots");
    } finally {
      setLoading(false);
    }
  }, [state, zh]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  async function onSave(e: FormEvent) {
    e.preventDefault();
    if (!state) return;
    setLoading(true);
    setErrMsg("");
    try {
      const list = await Desktop.bots(state.revision, {
        action: "save",
        name: name.trim(),
        role: role.trim(),
        modelId,
        allowWebSearch,
        channel: channelType ? { type: channelType, enabled: false } : undefined,
      });
      setBots(list ?? []);
      setName("");
      setRole("");
      setModelId("");
      setChannelType("");
      setAdding(false);
    } catch {
      setErrMsg(zh ? "保存 Bot 失败" : "Failed to save bot");
    } finally {
      setLoading(false);
    }
  }

  async function onRemove(id: string) {
    if (!state) return;
    setLoading(true);
    setErrMsg("");
    try {
      const list = await Desktop.bots(state.revision, {
        action: "remove",
        id,
        allowWebSearch: false,
      });
      setBots(list ?? []);
    } catch {
      setErrMsg(zh ? "至少保留一个 Bot" : "At least one bot must remain");
    } finally {
      setLoading(false);
    }
  }

  async function onRunRoom(e: FormEvent) {
    e.preventDefault();
    if (!state || !roomPrompt.trim() || selectedIds.length === 0) return;
    setRoomRunning(true);
    setErrMsg("");
    try {
      const res = await Desktop.botRoomTurn(state.revision, {
        botIds: selectedIds,
        question: roomPrompt.trim(),
        locale,
      });
      setRoomHistory((prev) => [...prev, res]);
      setRoomPrompt("");
    } catch {
      setErrMsg(
        zh
          ? "群聊执行失败，请确认已选择项目与模型"
          : "Group turn failed; ensure a project and model are active",
      );
    } finally {
      setRoomRunning(false);
    }
  }

  function toggleBot(id: string) {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  }

  return (
    <SettingsGroup
      setting="bots"
      title={zh ? "多 Bot 团队与群聊" : "Bots & Group Room"}
      action={
        <button
          type="button"
          className="icon"
          title={zh ? "新建 Bot" : "New Bot"}
          aria-label={zh ? "新建 Bot" : "New Bot"}
          disabled={busy || loading}
          onClick={() => setAdding((v) => !v)}
        >
          <Plus />
        </button>
      }
    >
      {bots.map((bot) => (
        <div className="settings-row" key={bot.id}>
          <div className="settings-row-meta">
            <div className="tool-head-line">
              <BotIcon size={14} />
              <strong>{bot.name}</strong>
              <span className="cap-pill">@{bot.id}</span>
              {bot.allowWebSearch && <span className="cap-pill">{zh ? "联网" : "Web"}</span>}
              {bot.channel?.type && <span className="cap-pill">{bot.channel.type}</span>}
            </div>
            <small>{bot.role}</small>
          </div>
          <div className="settings-row-control">
            <label style={{ display: "inline-flex", alignItems: "center", gap: 4, fontSize: 12 }}>
              <input
                type="checkbox"
                checked={selectedIds.includes(bot.id)}
                onChange={() => toggleBot(bot.id)}
              />
              {zh ? "加入群聊" : "In room"}
            </label>
            {bots.length > 1 && (
              <button
                type="button"
                className="icon"
                aria-label={zh ? `删除 ${bot.name}` : `Remove ${bot.name}`}
                disabled={busy || loading}
                onClick={() => void onRemove(bot.id)}
              >
                <Trash2 size={14} />
              </button>
            )}
          </div>
        </div>
      ))}

      {adding && (
        <form
          className="settings-block"
          onSubmit={(e) => void onSave(e)}
          style={{ display: "flex", flexDirection: "column", gap: 8 }}
        >
          <input
            placeholder={zh ? "Bot 名称（如 Architect / 架构师）" : "Bot name (e.g. Architect)"}
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
          />
          <textarea
            rows={2}
            placeholder={zh ? "角色定位与指令" : "Role & persona instructions"}
            value={role}
            onChange={(e) => setRole(e.target.value)}
            required
          />
          <select value={modelId} onChange={(e) => setModelId(e.target.value)}>
            <option value="">{zh ? "跟随当前对话模型" : "Use active workspace model"}</option>
            {(state?.profiles ?? []).map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} ({p.model})
              </option>
            ))}
          </select>
          <select
            value={channelType}
            onChange={(e) =>
              setChannelType(e.target.value as "" | "telegram" | "feishu" | "discord")
            }
          >
            <option value="">
              {zh ? "暂不绑定外部 IM 通道" : "No external IM channel binding"}
            </option>
            <option value="telegram">Telegram (Bot API)</option>
            <option value="feishu">Feishu / 飞书</option>
            <option value="discord">Discord</option>
          </select>
          <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 13 }}>
            <input
              type="checkbox"
              checked={allowWebSearch}
              onChange={(e) => setAllowWebSearch(e.target.checked)}
            />
            {zh ? "允许该 Bot 联网搜索" : "Allow web search"}
          </label>
          <div style={{ display: "flex", gap: 8 }}>
            <button type="submit" disabled={busy || loading}>
              {zh ? "保存 Bot" : "Save Bot"}
            </button>
            <button type="button" className="secondary" onClick={() => setAdding(false)}>
              {zh ? "取消" : "Cancel"}
            </button>
          </div>
        </form>
      )}

      <form
        className="settings-block"
        onSubmit={(e) => void onRunRoom(e)}
        style={{ display: "flex", flexDirection: "column", gap: 8 }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, opacity: 0.8 }}>
          <Users size={13} />
          <span>
            {zh
              ? `群聊测试（已选 ${selectedIds.length} 个 Bot，可用 @Bot名 指定优先发言）`
              : `Group room (${selectedIds.length} bots selected; use @Name to address a bot first)`}
          </span>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <input
            style={{ flex: 1 }}
            placeholder={
              zh
                ? "例如：@Reviewer 检查当前项目结构，@Lead 给出改进优先级"
                : "e.g. @Reviewer inspect this repo, @Lead prioritize next steps"
            }
            value={roomPrompt}
            disabled={roomRunning || !state?.project}
            onChange={(e) => setRoomPrompt(e.target.value)}
          />
          <button
            type="submit"
            disabled={
              roomRunning || !roomPrompt.trim() || selectedIds.length === 0 || !state?.project
            }
          >
            <Send size={13} />
            {roomRunning ? (zh ? "讨论中..." : "Running...") : zh ? "发送" : "Send"}
          </button>
        </div>
        {roomHistory.map((turn, idx) => (
          <div
            key={idx}
            style={{
              border: "1px solid var(--border)",
              borderRadius: 8,
              padding: 10,
              display: "flex",
              flexDirection: "column",
              gap: 6,
            }}
          >
            <small style={{ opacity: 0.75 }}>
              <strong>{zh ? "你" : "You"}:</strong> {turn.question}
            </small>
            {turn.replies.map((r) => (
              <div key={r.botId} style={{ fontSize: 13, lineHeight: 1.5 }}>
                <strong>{r.botName}</strong>
                {r.passed ? (
                  <small style={{ marginLeft: 6, opacity: 0.6 }}>
                    {zh ? "（无补充，PASS）" : "(PASS)"}
                  </small>
                ) : r.error ? (
                  <small style={{ marginLeft: 6 }}>{r.error}</small>
                ) : (
                  <div style={{ whiteSpace: "pre-wrap", marginTop: 2 }}>{r.answer}</div>
                )}
              </div>
            ))}
          </div>
        ))}
      </form>

      {errMsg && (
        <div className="settings-block">
          <small role="alert">{errMsg}</small>
        </div>
      )}
    </SettingsGroup>
  );
}
