import { useImperativeHandle, useState, type Ref } from "react";
import { AtSign, Hash } from "@kipivo/ui/icons";
import type { BotView } from "../../mygo.gen";
import type { CommandPicker } from "../skills/skill-picker";
import { isConversationID } from "./conversation-address";
import type { ConversationSummary } from "./types";

type Mode = "@" | "#";
type Option = { token: string; name: string; detail: string };

export function AddressPicker({
  ref,
  bots,
  conversations,
  bot,
  current,
  draft,
  select,
  disabled,
}: {
  ref: Ref<CommandPicker>;
  bots: BotView[];
  conversations: ConversationSummary[];
  bot: string;
  current: string;
  draft: string;
  select: (draft: string) => void;
  disabled: boolean;
}) {
  const [menu, setMenu] = useState<{ draft: string; mode?: Mode; index?: number }>();
  const active = menu?.draft === draft ? menu : undefined;
  // Only leading addresses are commands. Email addresses and body text stay literal.
  const match = draft.match(/^(\s*(?:(?:@\S+|#?conv_\S+)\s+)*)([@#])([^\s]*)$/);
  const query = match?.[3] && isConversationID(match[3]) ? null : match;
  const mode = disabled ? undefined : active ? active.mode : (query?.[2] as Mode | undefined);
  const search = (query?.[3] ?? "").toLowerCase();
  const index = active?.index ?? -1;
  const options: Option[] = [];
  if (mode === "@") {
    for (const b of bots) {
      if (b.id === bot) continue;
      const byID =
        /\s|^(conv_|bot_)/.test(b.name) ||
        bots.some((other) => other.id !== b.id && other.name === b.name);
      options.push({
        token: "@" + (byID ? b.id : b.name),
        name: b.name,
        detail: [b.specialty || "新建独立对话", byID ? b.id : ""].filter(Boolean).join(" · "),
      });
    }
  }
  if (mode) {
    for (const c of conversations) {
      if (c.id === current || !c.id.startsWith("conv_")) continue;
      const name = bots.find((b) => b.id === c.botId)?.name;
      options.push({
        token: mode + c.id,
        name: c.title || "未命名会话",
        detail: [mode === "@" ? "发到会话" : "引用会话", name, c.id].filter(Boolean).join(" · "),
      });
    }
  }
  const choices = options.filter((o) =>
    (o.name + " " + o.detail + " " + o.token).toLowerCase().includes(search),
  );
  function choose(option: Option) {
    const next = query ? query[1] + option.token + " " : option.token + " " + draft.trimStart();
    setMenu(undefined);
    select(next);
  }
  function toggle(next: Mode) {
    setMenu({ draft, mode: mode === next ? undefined : next });
  }
  useImperativeHandle(ref, () => ({
    handle(key) {
      if (!mode) return false;
      if (key === "Escape") {
        setMenu({ draft });
        return true;
      }
      if (!choices.length) return false;
      if (key === "ArrowUp" || key === "ArrowDown") {
        const next =
          key === "ArrowUp"
            ? index <= 0
              ? choices.length - 1
              : index - 1
            : (index + 1) % choices.length;
        setMenu({ draft, mode, index: next });
        return true;
      }
      if (key === "Tab" || key === "Enter") {
        const chosen = choices[Math.max(0, index)];
        if (chosen) choose(chosen);
        return true;
      }
      return false;
    },
  }));
  return (
    <>
      <button
        type="button"
        disabled={disabled}
        aria-label="发送给 Bot 或会话"
        aria-expanded={mode === "@"}
        onClick={() => toggle("@")}
        className="flex items-center gap-1 rounded-lg border border-line px-2 py-0.5 text-[11px] text-secondary hover:text-ink disabled:opacity-50"
      >
        <AtSign size={12} />
        发给
      </button>
      <button
        type="button"
        disabled={disabled}
        aria-label="引用会话"
        aria-expanded={mode === "#"}
        onClick={() => toggle("#")}
        className="flex items-center gap-1 rounded-lg border border-line px-2 py-0.5 text-[11px] text-secondary hover:text-ink disabled:opacity-50"
      >
        <Hash size={12} />
        引用
      </button>
      {mode && (
        <fieldset
          aria-label={mode === "@" ? "选择接收方" : "选择引用来源"}
          className="absolute inset-x-0 bottom-full z-20 mb-2 max-h-60 overflow-y-auto rounded-xl border border-line bg-surface p-1 text-xs shadow-picker"
        >
          <div className="flex items-center justify-between gap-2 px-3 py-2 text-secondary">
            <span>
              {mode === "@"
                ? "@Bot 新开对话 · @会话 ID 继续原对话"
                : "#会话 ID 只引用消息，发送前可检查原文"}
            </span>
            <button type="button" aria-label="关闭选择" onClick={() => setMenu({ draft })}>
              关闭
            </button>
          </div>
          {choices.length === 0 && (
            <p className="px-3 py-2 text-secondary">没有匹配项，可粘贴完整会话 ID。</p>
          )}
          {choices.map((o, i) => (
            <button
              key={o.token}
              type="button"
              ref={(el) => {
                if (el && index === i) el.scrollIntoView({ block: "nearest" });
              }}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => choose(o)}
              className={
                "flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left hover:bg-hover " +
                (index === i ? "bg-hover" : "")
              }
            >
              <strong className="max-w-[45%] shrink-0 truncate font-medium text-ink">
                {o.name}
              </strong>
              <span className="truncate text-secondary">{o.detail}</span>
            </button>
          ))}
        </fieldset>
      )}
    </>
  );
}
