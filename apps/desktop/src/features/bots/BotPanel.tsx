import { useState, useEffect, type Dispatch, type SetStateAction } from "react";
import { Bots, type BotView, type BotMemory } from "../../mygo.gen";
export function BotPanel({
  currentBot,
  bots,
  setBots,
  setSelectedBotId,
  model,
}: {
  currentBot: BotView;
  bots: BotView[];
  setBots: Dispatch<SetStateAction<BotView[]>>;
  setSelectedBotId: (id: string) => void;
  model: string;
}) {
  const [busy, setBusy] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [ref, setRef] = useState(currentBot.defaultModelRef || "");
  const currentBotId = currentBot.id,
    selectedBotId = currentBot.id;
  const [savingPerm, setSavingPerm] = useState<"web_search" | "fetch_content" | null>(null);
  const [editBotName, setEditBotName] = useState(currentBot.name);
  const [editBotInstructions, setEditBotInstructions] = useState(currentBot.instructions);
  const [newBotName, setNewBotName] = useState("");
  const [newBotInstructions, setNewBotInstructions] = useState("");
  const [botMemories, setBotMemories] = useState<BotMemory[]>([]);
  const [newMemoryText, setNewMemoryText] = useState("");
  useEffect(() => {
    if (!currentBotId) return;
    let active = true;
    Bots.listMemories(currentBotId).then(
      (list) => {
        if (!active) return;
        setBotMemories(list ?? []);
      },
      () => {
        if (!active) return;
        setBotMemories([]);
      },
    );
    return () => {
      active = false;
    };
  }, [currentBotId]);

  async function handleAddMemory() {
    if (!currentBot || !newMemoryText.trim()) return;
    setBusy(true);
    setErrorMessage(null);
    try {
      const created = await Bots.addMemory({
        botId: currentBot.id,
        content: newMemoryText.trim(),
      });
      setBotMemories((prev) => [created, ...prev]);
      setNewMemoryText("");
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "保存记忆失败");
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteMemory(memoryId: string) {
    if (!currentBot) return;
    setBusy(true);
    setErrorMessage(null);
    try {
      if (!window.confirm("删除这条记忆？此后的请求将不再使用它。")) return;
      await Bots.deleteMemory(currentBot.id, memoryId);
      setBotMemories((prev) => prev.filter((m) => m.id !== memoryId));
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "删除记忆失败");
    } finally {
      setBusy(false);
    }
  }

  function handleSelectBot(botId: string) {
    setSelectedBotId(botId);
    const found = bots.find((b) => b.id === botId);
    if (found) {
      setEditBotName(found.name);
      setEditBotInstructions(found.instructions);
    }
  }

  async function handleSaveBot() {
    if (!currentBot || !editBotName.trim()) return;
    setBusy(true);
    setErrorMessage(null);
    try {
      const updated = await Bots.updateBot({
        id: currentBot.id,
        name: editBotName.trim(),
        instructions: editBotInstructions,
        defaultModelRef: ref,
      });
      setBots((prev) => prev.map((b) => (b.id === updated.id ? updated : b)));
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "保存 Bot 失败");
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateBot() {
    if (!newBotName.trim()) return;
    setBusy(true);
    setErrorMessage(null);
    try {
      const created = await Bots.createBot({
        name: newBotName.trim(),
        instructions: newBotInstructions,
        defaultModelRef: "",
      });
      setBots((prev) => [...prev, created]);
      setSelectedBotId(created.id);
      setEditBotName(created.name);
      setEditBotInstructions(created.instructions);
      setNewBotName("");
      setNewBotInstructions("");
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "创建 Bot 失败");
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteBot(botId: string) {
    setBusy(true);
    setErrorMessage(null);
    try {
      if (!window.confirm("删除此 Bot 及其记忆和定时任务？")) return;
      await Bots.deleteBot(botId);
      const next = bots.filter((b) => b.id !== botId);
      setBots(next);
      if (selectedBotId === botId && next[0]) {
        setSelectedBotId(next[0].id);
        setEditBotName(next[0].name);
        setEditBotInstructions(next[0].instructions);
      }
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "删除 Bot 失败（请先清空其下对话）");
    } finally {
      setBusy(false);
    }
  }

  async function handleToggleScopedBotPerm(
    botId: string,
    capability: "web_search" | "fetch_content",
    enabled: boolean,
    scheduled = false,
  ) {
    const previous = bots;
    setSavingPerm(capability);
    setErrorMessage(null);
    setBots((prev) =>
      prev.map((b) =>
        b.id !== botId
          ? b
          : scheduled
            ? {
                ...b,
                scheduledWebSearch: capability === "web_search" ? enabled : b.scheduledWebSearch,
                scheduledFetchContent:
                  capability === "fetch_content" ? enabled : b.scheduledFetchContent,
              }
            : {
                ...b,
                webSearch: capability === "web_search" ? enabled : b.webSearch,
                fetchContent: capability === "fetch_content" ? enabled : b.fetchContent,
              },
      ),
    );
    try {
      const updated = scheduled
        ? await Bots.setBotScheduledWebPermission({ botId, capability, enabled })
        : await Bots.setBotWebPermission({ botId, capability, enabled });
      setBots((prev) => prev.map((b) => (b.id === updated.id ? updated : b)));
    } catch (error) {
      setBots(previous);
      setErrorMessage(error instanceof Error ? error.message : "保存 Bot 权限失败");
    } finally {
      setSavingPerm(null);
    }
  }

  return (
    <>
      {errorMessage && (
        <p role="alert" className="text-xs text-accent">
          {errorMessage}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="max-w-full truncate">默认模型 · {ref || "跟随应用"}</span>
        <button className="text-accent" onClick={() => setRef(model)}>
          使用当前模型
        </button>
        <button onClick={() => setRef("")}>跟随应用</button>
      </div>
      <div className="mt-3 space-y-2 rounded-xl border border-line bg-hover p-3 text-xs">
        <div className="flex items-center gap-2">
          <select
            aria-label="选择当前 Bot"
            value={currentBot.id}
            onChange={(event) => handleSelectBot(event.target.value)}
            className="min-w-0 flex-1 rounded-lg border border-line bg-canvas px-2 py-1 text-xs text-ink outline-none focus:border-accent"
          >
            {bots.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
                {b.isDefault ? "（默认）" : ""} · v{b.revision}
              </option>
            ))}
          </select>
          {!currentBot.isDefault ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleDeleteBot(currentBot.id)}
              className="shrink-0 rounded-lg border border-line px-2 py-1 text-[11px] text-secondary hover:text-ink disabled:opacity-50"
            >
              删除
            </button>
          ) : null}
        </div>

        <div className="grid gap-1.5">
          <input
            type="text"
            value={editBotName}
            onChange={(event) => setEditBotName(event.target.value)}
            placeholder="Bot 名称"
            aria-label="编辑 Bot 名称"
            className="rounded-lg border border-line bg-canvas px-2 py-1 text-xs text-ink outline-none focus:border-accent"
          />
          <textarea
            rows={2}
            value={editBotInstructions}
            onChange={(event) => setEditBotInstructions(event.target.value)}
            placeholder="系统指令（每次保存自动递增版本号，不影响已开始的运行）"
            aria-label="编辑 Bot 指令"
            className="resize-none rounded-lg border border-line bg-canvas px-2 py-1 text-xs text-ink outline-none focus:border-accent"
          />
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] text-secondary">
              版本 v{currentBot.revision} · 权限与上下文按 Bot 独立隔离
            </span>
            <button
              type="button"
              disabled={busy || !editBotName.trim()}
              onClick={() => void handleSaveBot()}
              className="shrink-0 rounded-lg bg-ink px-2.5 py-1 text-xs font-medium text-canvas disabled:opacity-50"
            >
              保存 Bot
            </button>
          </div>
        </div>

        <div className="space-y-1.5 border-t border-line pt-2">
          <div className="text-[11px] font-medium text-secondary">
            {currentBot.name} 独立联网权限
          </div>
          <label className="flex items-center justify-between gap-2 text-[11px] text-ink">
            <span>自动允许网页搜索（web_search）</span>
            <input
              type="checkbox"
              checked={currentBot.webSearch}
              disabled={savingPerm !== null}
              onChange={(event) =>
                void handleToggleScopedBotPerm(currentBot.id, "web_search", event.target.checked)
              }
              className="accent-accent"
            />
          </label>
          <label className="flex items-center justify-between gap-2 text-[11px] text-ink">
            <span>自动允许读取公开网页（fetch_content）</span>
            <input
              type="checkbox"
              checked={currentBot.fetchContent}
              disabled={savingPerm !== null}
              onChange={(event) =>
                void handleToggleScopedBotPerm(currentBot.id, "fetch_content", event.target.checked)
              }
              className="accent-accent"
            />
          </label>
          <div className="pt-1 text-[11px] font-medium text-secondary">
            {currentBot.name} 定时任务独立权限（与交互式隔离）
          </div>
          <label className="flex items-center justify-between gap-2 text-[11px] text-ink">
            <span>定时任务允许网页搜索（scheduled）</span>
            <input
              type="checkbox"
              checked={currentBot.scheduledWebSearch}
              disabled={savingPerm !== null}
              onChange={(event) =>
                void handleToggleScopedBotPerm(
                  currentBot.id,
                  "web_search",
                  event.target.checked,
                  true,
                )
              }
              className="accent-accent"
            />
          </label>
          <label className="flex items-center justify-between gap-2 text-[11px] text-ink">
            <span>定时任务允许读取网页（scheduled）</span>
            <input
              type="checkbox"
              checked={currentBot.scheduledFetchContent}
              disabled={savingPerm !== null}
              onChange={(event) =>
                void handleToggleScopedBotPerm(
                  currentBot.id,
                  "fetch_content",
                  event.target.checked,
                  true,
                )
              }
              className="accent-accent"
            />
          </label>
        </div>

        <div className="space-y-1.5 border-t border-line pt-2">
          <div className="text-[11px] font-medium text-secondary">
            {currentBot.name} 显式记忆（按 Bot 隔离）
          </div>
          <div className="flex gap-2">
            <input
              type="text"
              value={newMemoryText}
              onChange={(event) => setNewMemoryText(event.target.value)}
              placeholder="添加该 Bot 需记住的偏好或背景…"
              aria-label="添加 Bot 记忆"
              className="min-w-0 flex-1 rounded-lg border border-line bg-canvas px-2 py-1 text-xs text-ink outline-none focus:border-accent"
            />
            <button
              type="button"
              disabled={busy || !newMemoryText.trim()}
              onClick={() => void handleAddMemory()}
              className="shrink-0 rounded-lg border border-line px-2 py-1 text-[11px] text-ink hover:border-accent disabled:opacity-50"
            >
              记住
            </button>
          </div>
          {botMemories.length > 0 ? (
            <ul className="space-y-1">
              {botMemories.map((mem) => (
                <li
                  key={mem.id}
                  className="flex items-center justify-between gap-2 rounded-lg bg-canvas px-2 py-1 text-[11px]"
                >
                  <span className="truncate text-ink">{mem.content}</span>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleDeleteMemory(mem.id)}
                    className="shrink-0 text-secondary hover:text-ink"
                  >
                    删除
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-[11px] text-secondary">暂无记忆条目。</p>
          )}
        </div>

        <div className="grid gap-1.5 border-t border-line pt-2">
          <div className="text-[11px] font-medium text-secondary">新建命名 Bot</div>
          <input
            type="text"
            value={newBotName}
            onChange={(event) => setNewBotName(event.target.value)}
            placeholder="新 Bot 名称（如 调研助手）"
            aria-label="新建 Bot 名称"
            className="rounded-lg border border-line bg-canvas px-2 py-1 text-xs text-ink outline-none focus:border-accent"
          />
          <div className="flex gap-2">
            <input
              type="text"
              value={newBotInstructions}
              onChange={(event) => setNewBotInstructions(event.target.value)}
              placeholder="可选初始系统指令"
              aria-label="新建 Bot 指令"
              className="min-w-0 flex-1 rounded-lg border border-line bg-canvas px-2 py-1 text-xs text-ink outline-none focus:border-accent"
            />
            <button
              type="button"
              disabled={busy || !newBotName.trim()}
              onClick={() => void handleCreateBot()}
              className="shrink-0 rounded-lg bg-ink px-2.5 py-1 text-xs font-medium text-canvas disabled:opacity-50"
            >
              创建
            </button>
          </div>
        </div>
      </div>
    </>
  );
}
