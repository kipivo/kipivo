import { useState, useEffect, useImperativeHandle, type Ref } from "react";
import { Automations, type Info } from "../../mygo.gen";
import { formatAppError } from "../../lib/app-error";

export type CommandPicker = { handle: (key: string) => boolean };

export function SkillPicker({
  ref,
  draft,
  bot,
  select,
}: {
  ref: Ref<CommandPicker>;
  draft: string;
  bot: string;
  select: (value: string) => void;
}) {
  const [result, setResult] = useState<{
    input: string;
    choices?: Info[];
    hint?: string;
    index?: number;
  }>();
  const active = result?.input === draft ? result : undefined;
  const choices = active?.choices ?? [];
  const index = active?.index ?? -1;
  function choose(item: Info) {
    select((item.template ? "/" : "/skill:") + item.name + " ");
  }
  useImperativeHandle(ref, () => ({
    handle(key) {
      if (!choices.length) return false;
      if (key === "Escape") {
        setResult(undefined);
        return true;
      }
      if (key === "ArrowDown" || key === "ArrowUp") {
        const next =
          key === "ArrowDown"
            ? (index + 1) % choices.length
            : index <= 0
              ? choices.length - 1
              : index - 1;
        setResult({ input: draft, choices, index: next });
        return true;
      }
      if (key === "Tab" || (key === "Enter" && index >= 0)) {
        choose(choices[Math.max(index, 0)]!);
        return true;
      }
      return false;
    },
  }));
  useEffect(() => {
    if (!bot || !draft.trim()) return;
    let live = true;
    const query = draft.match(/^\/(skill:)?([^\s/:]*)$/);
    const timer = window.setTimeout(
      () => {
        if (query) {
          const filter = (query[2] ?? "").toLowerCase();
          void Automations.listSkills(bot).then(
            (list) => {
              if (live)
                setResult({
                  input: draft,
                  choices: (list ?? []).filter(
                    (s) =>
                      s.enabled &&
                      (!query[1] || !s.template) &&
                      (s.name.includes(filter) || s.description.toLowerCase().includes(filter)),
                  ),
                });
            },
            () => {
              if (live) setResult(undefined);
            },
          );
        } else {
          void Automations.matchSkill(bot, draft).then(
            (match) => {
              if (live)
                setResult({
                  input: draft,
                  hint: match?.name
                    ? (match.template
                        ? "将展开模板 /"
                        : match.automatic
                          ? "将自动使用 /"
                          : "已选择 /") + match.name
                    : "",
                });
            },
            (e) => {
              if (live) setResult({ input: draft, hint: formatAppError(e, "") });
            },
          );
        }
      },
      query ? 40 : 300,
    );
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [bot, draft]);
  return (
    <>
      {choices.length > 0 && (
        <div className="absolute inset-x-0 bottom-full z-10 mb-2 max-h-56 overflow-y-auto rounded-xl border border-line bg-surface p-1 shadow-picker">
          {choices.map((s, i) => (
            <button
              key={s.name}
              type="button"
              ref={(el) => {
                if (el && i === index) el.scrollIntoView({ block: "nearest" });
              }}
              className={
                "flex w-full items-center gap-3 rounded-lg px-3 py-2 text-xs hover:bg-hover " +
                (index === i ? "bg-hover" : "")
              }
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => choose(s)}
            >
              <strong className="shrink-0">/{s.name}</strong>
              <span className="truncate text-secondary">{s.hint || s.description}</span>
              <span className="ml-auto shrink-0 text-secondary">
                {s.template ? "模板" : "技能"}
              </span>
            </button>
          ))}
        </div>
      )}
      {active?.hint && <output className="text-xs text-secondary">{active.hint}</output>}
    </>
  );
}
