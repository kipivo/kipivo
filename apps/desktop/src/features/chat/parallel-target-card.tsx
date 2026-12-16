import { useEffect, useState } from "react";
import { ChevronDown } from "@kipivo/ui/icons";
import { uiField } from "@kipivo/ui";
import { Providers, type ProviderView, type WorkTarget } from "../../mygo.gen";

export function ParallelTargetCard({
  target,
  index,
  mode,
  providers,
  change,
}: {
  target: WorkTarget;
  index: number;
  mode: string;
  providers: ProviderView[];
  change: (t: WorkTarget) => void;
}) {
  const [catalog, setCatalog] = useState<string[]>([]);
  const [pricingOpen, setPricingOpen] = useState(
    target.inputPrice != null || target.outputPrice != null,
  );

  useEffect(() => {
    if (!index) return;
    let current = true;
    Providers.listModels(target.providerId).then(
      (rows) => {
        if (current) setCatalog(rows ?? []);
      },
      () => {
        if (current) setCatalog([]);
      },
    );
    return () => {
      current = false;
    };
  }, [index, target.providerId]);

  const name =
    index === 0
      ? "主模型"
      : mode === "route" || mode === "plan"
        ? "轻量模型"
        : mode === "assist"
          ? "辅助模型"
          : "模型 " + (index + 1);

  return (
    <div className="space-y-2.5 px-4 py-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="font-medium text-ink">{name}</span>
          {index === 0 && (
            <span className="rounded-full border border-line bg-canvas px-2 py-0.5 text-[10px] text-secondary">
              当前会话默认
            </span>
          )}
        </div>
        <button
          type="button"
          aria-expanded={pricingOpen}
          onClick={() => setPricingOpen((open) => !open)}
          className="inline-flex items-center gap-1 text-[11px] text-secondary transition-colors hover:text-ink"
        >
          估算费用 · 可选
          <ChevronDown
            size={13}
            className={`transition-transform ${pricingOpen ? "rotate-180" : ""}`}
          />
        </button>
      </div>

      <div className="grid grid-cols-1 gap-2 sm:grid-cols-[2fr_3fr]">
        <select
          className={uiField}
          aria-label={name + "服务商"}
          value={target.providerId}
          disabled={!index}
          onChange={(e) => {
            setCatalog([]);
            change({ providerId: e.target.value, modelId: "" });
          }}
        >
          {providers.map((p) => (
            <option key={p.id} value={p.id}>
              {p.displayName}
            </option>
          ))}
        </select>
        <input
          className={uiField}
          placeholder="选择或输入模型 ID"
          aria-label={name + " ID"}
          list={"choices-" + index}
          readOnly={!index}
          value={target.modelId}
          onChange={(e) => change({ ...target, modelId: e.target.value })}
        />
        <datalist id={"choices-" + index}>
          {catalog.map((id) => (
            <option key={id} value={id}>
              {id}
            </option>
          ))}
        </datalist>
      </div>

      {pricingOpen && (
        <div className="grid grid-cols-2 gap-2.5 rounded-lg bg-canvas p-2.5 text-[11px] text-secondary">
          {(["inputPrice", "outputPrice"] as const).map((k, i) => (
            <label key={k} className="grid gap-1">
              <span>{i ? "输出" : "输入"}美元 / 百万 Token</span>
              <input
                type="number"
                className={uiField + " bg-surface"}
                min={0}
                max={1000000}
                step="any"
                placeholder="不估算"
                value={target[k] ?? ""}
                onChange={(e) =>
                  change({ ...target, [k]: e.target.value ? Number(e.target.value) : undefined })
                }
              />
            </label>
          ))}
        </div>
      )}
    </div>
  );
}
