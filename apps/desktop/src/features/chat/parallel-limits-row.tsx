import { chatClient } from "./bridge";
import { useEffect, useState } from "react";
import { readOnMount } from "../../lib/read-on-mount";
import { ChevronDown } from "@kipivo/ui/icons";
import { uiButton, uiField } from "@kipivo/ui";
import type { Limits } from "../../mygo.gen";

export function ParallelLimitsRow() {
  const [limits, setLimits] = useState<Limits>();
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");

  useEffect(() => {
    return readOnMount((signal) => chatClient.query("model.limits", {}, signal), setLimits);
  }, []);

  if (!limits) return null;

  const valid =
    limits.global <= 32 &&
    limits.global >= limits.provider &&
    limits.provider >= limits.model &&
    limits.model >= 1 &&
    Object.values(limits).every(Number.isInteger);

  return (
    <div className="px-4 py-3">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center justify-between gap-2 text-left"
      >
        <div className="min-w-0">
          <p className="font-medium text-ink">
            工作区并发上限 · {limits.global} / {limits.provider} / {limits.model}
          </p>
          <p className="mt-0.5 text-[11px] text-secondary">总计 / 单服务商 / 单模型最大并发数</p>
        </div>
        <ChevronDown
          size={14}
          className={`shrink-0 text-secondary transition-transform ${open ? "rotate-180" : ""}`}
        />
      </button>

      {open && (
        <div className="mt-3 space-y-2.5 border-t border-line pt-3">
          <div className="grid grid-cols-3 gap-2">
            {(["global", "provider", "model"] as const).map((key, i) => (
              <label className="grid gap-1 text-[11px] text-secondary" key={key}>
                <span>{["总计", "单服务商", "单模型"][i]}</span>
                <input
                  className={uiField}
                  type="number"
                  min={1}
                  max={32}
                  value={limits[key]}
                  onChange={(e) => {
                    setLimits({ ...limits, [key]: Number(e.target.value) });
                    setNote("");
                  }}
                />
              </label>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              disabled={!valid}
              className={uiButton.secondary}
              onClick={() =>
                void chatClient.invoke("model.configure", limits).then(
                  () => setNote("已应用至当前工作区，重新打开后恢复默认值"),
                  () => setNote("无法调整上限"),
                )
              }
            >
              应用上限
            </button>
            <span className={`text-[11px] ${valid ? "text-secondary" : "text-accent"}`}>
              {valid ? note : "总计 ≥ 单服务商 ≥ 单模型，最多 32 路"}
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
