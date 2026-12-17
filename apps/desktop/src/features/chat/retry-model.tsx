import { useState } from "react";
import { uiButton, uiField } from "@kipivo/ui";
import { SettingsDialog } from "../settings/settings-dialog";
import type { ProviderView } from "../../mygo.gen";

export interface Selection {
  providerId: string;
  modelId: string;
}

export function RetryModel({
  selection,
  providers,
  confirm,
  close,
}: {
  selection: Selection;
  providers: ProviderView[];
  confirm: (selection: Selection) => void;
  close: () => void;
}) {
  const [id, setId] = useState(selection.providerId);
  const [model, setModel] = useState(selection.modelId);
  const provider = providers.find((p) => p.id === id);
  const ready = provider?.builtIn || provider?.hasCredential;
  return (
    <SettingsDialog title="换模型再问" close={close}>
      <div className="grid gap-3 text-sm">
        <p className="text-xs text-secondary">
          使用原问题生成另一个回答，保留现有版本。仅本次使用所选模型。
        </p>
        <select
          className={uiField}
          aria-label="重试服务"
          value={id}
          onChange={(e) => {
            const value = e.target.value;
            setId(value);
            setModel(
              value === "fixture"
                ? "fixture-text"
                : value === selection.providerId
                  ? selection.modelId
                  : "",
            );
          }}
        >
          {providers.map((p) => (
            <option key={p.id} value={p.id} disabled={!p.builtIn && !p.hasCredential}>
              {p.displayName}
            </option>
          ))}
        </select>
        {!provider?.builtIn && (
          <>
            <input
              aria-label="重试模型"
              placeholder="模型 ID"
              value={model}
              onChange={(e) => setModel(e.target.value)}
              spellCheck={false}
              autoCorrect="off"
              autoCapitalize="none"
              className={uiField}
            />
            <p className="rounded-lg border border-accent/25 bg-accent/5 px-3 py-2 text-xs text-accent">
              重试会再次调用模型，可能产生额外费用。
            </p>
          </>
        )}
        <button
          type="button"
          disabled={!ready || !model.trim()}
          className={uiButton.primary}
          onClick={() => confirm({ providerId: id, modelId: model.trim() })}
        >
          生成新版本
        </button>
      </div>
    </SettingsDialog>
  );
}
