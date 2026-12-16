import { useState, useEffect, type Dispatch, type SetStateAction } from "react";
import { SettingsCard, SettingsSection, uiButton, uiField } from "@kipivo/ui";
import { formatAppError } from "../../lib/app-error";
import { Bots, type BotView, type BotMemory } from "../../mygo.gen";

const ghostButton =
  "rounded-md px-2 py-1 text-[11px] font-medium text-secondary transition-colors hover:bg-hover hover:text-ink disabled:opacity-40";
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
  const [specialty, setSpecialty] = useState(currentBot.specialty ?? "");
  const [newSpecialty, setNewSpecialty] = useState("");
  const [editBotInstructions, setEditBotInstructions] = useState(currentBot.instructions);
  const [newBotName, setNewBotName] = useState("");
  const [newBotInstructions, setNewBotInstructions] = useState("");
  const [botMemories, setBotMemories] = useState<BotMemory[]>([]);
  const [newMemoryText, setNewMemoryText] = useState("");
  const [editing, setEditing] = useState<BotMemory | null>(null);
  function resetMemory() {
    setEditing(null);
    setNewMemoryText("");
  }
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
        replacesId: editing?.id,
      });
      setBotMemories((prev) => [created, ...prev.filter((m) => m.id !== editing?.id)]);
      resetMemory();
    } catch (error) {
      setErrorMessage(formatAppError(error, "保存记忆失败"));
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteMemory(memoryId: string) {
    if (!currentBot) return;
    if (!window.confirm("删除这条记忆？此后的请求将不再使用它。")) return;
    setBusy(true);
    setErrorMessage(null);
    try {
      await Bots.deleteMemory(currentBot.id, memoryId);
      if (editing?.id === memoryId) resetMemory();
      setBotMemories((prev) => prev.filter((m) => m.id !== memoryId));
    } catch (error) {
      setErrorMessage(formatAppError(error, "删除记忆失败"));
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
        specialty,
        defaultModelRef: ref,
      });
      setBots((prev) => prev.map((b) => (b.id === updated.id ? updated : b)));
    } catch (error) {
      setErrorMessage(formatAppError(error, "保存 Bot 失败"));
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
        specialty: newSpecialty,
        defaultModelRef: "",
      });
      setBots((prev) => [...prev, created]);
      setSelectedBotId(created.id);
      setEditBotName(created.name);
      setEditBotInstructions(created.instructions);
      setNewSpecialty("");
      setNewBotName("");
      setNewBotInstructions("");
    } catch (error) {
      setErrorMessage(formatAppError(error, "创建 Bot 失败"));
    } finally {
      setBusy(false);
    }
  }

  async function togglePartner(id: string, enabled: boolean) {
    setBusy(true);
    setErrorMessage(null);
    try {
      setBots(await Bots.setPartnership(currentBot.id, id, enabled));
    } catch (error) {
      setErrorMessage(formatAppError(error, "更新协作伙伴失败"));
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteBot(botId: string) {
    if (!window.confirm("删除此 Bot 及其记忆和定时任务？")) return;
    setBusy(true);
    setErrorMessage(null);
    try {
      await Bots.deleteBot(botId);
      const next = bots
        .filter((b) => b.id !== botId)
        .map((b) => ({ ...b, partnerIds: (b.partnerIds ?? []).filter((id) => id !== botId) }));
      setBots(next);
      if (selectedBotId === botId && next[0]) {
        setSelectedBotId(next[0].id);
        setEditBotName(next[0].name);
        setEditBotInstructions(next[0].instructions);
      }
    } catch (error) {
      setErrorMessage(formatAppError(error, "删除 Bot 失败（请先清空其下对话）"));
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
      setErrorMessage(formatAppError(error, "保存 Bot 权限失败"));
    } finally {
      setSavingPerm(null);
    }
  }

  return (
    <div className="space-y-5 text-xs">
      {errorMessage && (
        <p role="alert" className="rounded-xl bg-hover px-3.5 py-2.5 text-xs text-accent">
          {errorMessage}
        </p>
      )}

      <SettingsSection title="当前 Bot">
        <SettingsCard>
          <div className="space-y-3 px-4 py-3">
            <div className="flex items-center gap-2">
              <select
                aria-label="选择当前 Bot"
                value={currentBot.id}
                onChange={(event) => handleSelectBot(event.target.value)}
                className={uiField + " min-w-0 flex-1"}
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
                  className={uiButton.danger + " shrink-0"}
                >
                  删除
                </button>
              ) : null}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-canvas px-3 py-2">
              <span className="min-w-0 truncate text-secondary">
                默认模型 · <span className="font-medium text-ink">{ref || "跟随应用"}</span>
              </span>
              <div className="flex shrink-0 items-center gap-1.5">
                <button type="button" className={uiButton.secondary} onClick={() => setRef(model)}>
                  使用当前模型
                </button>
                <button type="button" className={ghostButton} onClick={() => setRef("")}>
                  跟随应用
                </button>
              </div>
            </div>

            <div className="grid gap-2">
              <input
                type="text"
                value={editBotName}
                onChange={(event) => setEditBotName(event.target.value)}
                placeholder="Bot 名称"
                aria-label="编辑 Bot 名称"
                className={uiField}
              />
              <input
                type="text"
                maxLength={160}
                value={specialty}
                onChange={(e) => setSpecialty(e.target.value)}
                aria-label="协作专长"
                placeholder="协作专长，例如核实一手资料、整理数据（对协作伙伴可见）"
                className={uiField}
              />
              <textarea
                rows={2}
                value={editBotInstructions}
                onChange={(event) => setEditBotInstructions(event.target.value)}
                placeholder="系统指令（每次保存自动递增版本号，不影响已开始的运行）"
                aria-label="编辑 Bot 指令"
                className={uiField + " resize-none"}
              />
              <div className="flex items-center justify-between gap-2 pt-0.5">
                <span className="text-[11px] text-secondary tabular-nums">
                  版本 v{currentBot.revision} · 权限与上下文按 Bot 独立隔离
                </span>
                <button
                  type="button"
                  disabled={busy || !editBotName.trim()}
                  onClick={() => void handleSaveBot()}
                  className={uiButton.primary + " shrink-0"}
                >
                  保存 Bot
                </button>
              </div>
            </div>
          </div>
        </SettingsCard>
      </SettingsSection>

      <section aria-label="协作伙伴" className="space-y-2.5">
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-medium text-secondary">协作伙伴</h3>
          <span className="text-[11px] text-secondary tabular-nums">
            已配对 {currentBot.partnerIds?.length ?? 0}
          </span>
        </div>
        <p className="text-[11px] leading-relaxed text-secondary">
          配对后双方可看到彼此的名称和专长，互相委派任务。每次委派都需确认。接收方使用自己的默认模型，未指定时沿用发起方模型。
        </p>
        {bots.length === 1 ? (
          <p className="rounded-xl border border-line bg-canvas px-4 py-3 text-secondary">
            在下方创建另一个 Bot，即可开启协作。
          </p>
        ) : (
          <SettingsCard>
            {bots
              .filter((b) => b.id !== currentBot.id)
              .map((peer) => (
                <label
                  key={peer.id}
                  className="flex cursor-pointer items-center justify-between gap-3 px-4 py-3"
                >
                  <span className="min-w-0 break-words">
                    <strong className="font-medium text-ink">{peer.name}</strong>
                    <span className="block text-[11px] text-secondary">
                      {peer.specialty || "尚未填写协作专长"}
                    </span>
                  </span>
                  <input
                    type="checkbox"
                    className="accent-accent"
                    aria-label={"与 " + peer.name + " 互相委派"}
                    disabled={busy || savingPerm !== null}
                    checked={currentBot.partnerIds?.includes(peer.id) ?? false}
                    onChange={(e) => void togglePartner(peer.id, e.target.checked)}
                  />
                </label>
              ))}
          </SettingsCard>
        )}
      </section>

      <SettingsSection title={`${currentBot.name} 独立联网权限`}>
        <SettingsCard>
          <label className="flex cursor-pointer items-center justify-between gap-3 px-4 py-3 text-ink">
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
          <label className="flex cursor-pointer items-center justify-between gap-3 px-4 py-3 text-ink">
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
          <div className="bg-canvas px-4 py-2 text-[11px] font-medium text-secondary">
            {currentBot.name} 定时任务独立权限（与交互式隔离）
          </div>
          <label className="flex cursor-pointer items-center justify-between gap-3 px-4 py-3 text-ink">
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
          <label className="flex cursor-pointer items-center justify-between gap-3 px-4 py-3 text-ink">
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
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={`${currentBot.name} 显式记忆（按 Bot 隔离）`}>
        <SettingsCard>
          <div className="space-y-3 px-4 py-3">
            <div className="flex gap-2">
              <input
                type="text"
                value={newMemoryText}
                onChange={(event) => setNewMemoryText(event.target.value)}
                placeholder="添加该 Bot 需记住的偏好或背景…"
                aria-label="添加 Bot 记忆"
                className={uiField + " min-w-0 flex-1"}
              />
              <button
                type="button"
                disabled={busy || !newMemoryText.trim()}
                onClick={() => void handleAddMemory()}
                className={uiButton.secondary + " shrink-0"}
              >
                {editing ? "保存更正" : "记住"}
              </button>
              {editing && (
                <button type="button" disabled={busy} className={ghostButton} onClick={resetMemory}>
                  取消
                </button>
              )}
            </div>
            {botMemories.length > 0 ? (
              <ul className="divide-y divide-line rounded-lg border border-line bg-canvas">
                {botMemories.map((mem) => (
                  <li
                    key={mem.id}
                    className="flex items-center justify-between gap-2 px-3 py-2 text-[11px]"
                  >
                    <span className="min-w-0 flex-1 wrap-anywhere text-ink">{mem.content}</span>
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        disabled={busy}
                        className={ghostButton}
                        onClick={() => {
                          setEditing(mem);
                          setNewMemoryText(mem.content);
                        }}
                      >
                        更正
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleDeleteMemory(mem.id)}
                        className={uiButton.danger}
                      >
                        删除
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-[11px] text-secondary">暂无记忆条目。</p>
            )}
          </div>
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="新建命名 Bot">
        <SettingsCard>
          <div className="grid gap-2 px-4 py-3">
            <input
              type="text"
              value={newBotName}
              onChange={(event) => setNewBotName(event.target.value)}
              placeholder="新 Bot 名称（如 调研助手）"
              aria-label="新建 Bot 名称"
              className={uiField}
            />
            <input
              type="text"
              value={newSpecialty}
              onChange={(e) => setNewSpecialty(e.target.value)}
              maxLength={160}
              aria-label="新建 Bot 协作专长"
              placeholder="可选协作专长（对协作伙伴可见）"
              className={uiField}
            />
            <div className="flex gap-2">
              <input
                type="text"
                value={newBotInstructions}
                onChange={(event) => setNewBotInstructions(event.target.value)}
                placeholder="可选初始系统指令"
                aria-label="新建 Bot 指令"
                className={uiField + " min-w-0 flex-1"}
              />
              <button
                type="button"
                disabled={busy || !newBotName.trim()}
                onClick={() => void handleCreateBot()}
                className={uiButton.primary + " shrink-0"}
              >
                创建
              </button>
            </div>
          </div>
        </SettingsCard>
      </SettingsSection>
    </div>
  );
}
