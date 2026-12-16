import { useId, useRef } from "react";
import { Users } from "@kipivo/ui/icons";
import type { BotView } from "../../mygo.gen";

export function PartnerPicker({
  partners,
  disabled,
  supported,
  insert,
}: {
  partners: BotView[];
  disabled: boolean;
  supported: boolean;
  insert: (request: string) => void;
}) {
  const id = useId();
  const menu = useRef<HTMLDivElement>(null);
  if (!partners.length) return null;
  function request(list: BotView[]) {
    insert(
      "请将适合的子任务分配给" +
        list.map((b) => "「" + b.name + "」").join("、") +
        "，并汇总协作结果。",
    );
    menu.current?.hidePopover();
  }
  return (
    <>
      <button
        type="button"
        disabled={disabled}
        aria-label="Bot 协作"
        popoverTarget={id}
        className="flex shrink-0 items-center gap-1 rounded-full px-2 py-1 text-secondary hover:bg-hover disabled:opacity-50"
      >
        <Users size={14} />
        <span className="hidden sm:inline">协作</span>
      </button>
      <div
        id={id}
        ref={menu}
        popover="auto"
        className="fixed inset-auto bottom-14 left-[max(1rem,calc(50%-10rem))] max-h-[65dvh] w-[min(20rem,90vw)] overflow-y-auto rounded-2xl border border-line bg-surface p-2 text-left text-xs shadow-lg"
      >
        <p className="px-2 py-1.5 leading-relaxed text-secondary">
          {supported
            ? "选择伙伴，将分工要求加入草稿。模型提出具体任务后，由你确认。"
            : "当前模型未启用工具调用，无法发起委派。"}
        </p>
        {partners.map((peer) => (
          <button
            type="button"
            key={peer.id}
            disabled={!supported}
            onClick={() => request([peer])}
            className="block w-full rounded-lg px-2 py-2 text-left hover:bg-hover disabled:opacity-50"
          >
            <span className="block font-medium text-ink">{peer.name}</span>
            <span className="block wrap-anywhere text-secondary">
              {peer.specialty || "通用协作"}
            </span>
          </button>
        ))}
        {partners.length > 1 && partners.length <= 4 && (
          <button
            type="button"
            disabled={!supported}
            onClick={() => request(partners)}
            className="w-full rounded-lg px-2 py-2 text-left text-accent hover:bg-hover disabled:opacity-50"
          >
            邀请全部伙伴
          </button>
        )}
      </div>
    </>
  );
}
