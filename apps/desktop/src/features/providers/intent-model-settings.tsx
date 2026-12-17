import { useState } from "react";
import { SettingsCard, SettingsSection, uiButton } from "@kipivo/ui";
import { toast } from "@kipivo/ui/toast";
import type { IntentModel, ProviderView } from "../../mygo.gen";
import { ModelPicker } from "./model-picker";

export function IntentModelSettings({
  providers,
  router,
  save,
  onCatalogChange,
}: {
  providers: ProviderView[];
  router?: IntentModel;
  save: (model?: IntentModel) => void;
  onCatalogChange: () => void;
}) {
  const [draft, setDraft] = useState<IntentModel>();
  const available = providers.filter((p) => !p.builtIn && p.hasCredential);
  const first = available[0];
  const current = available.find((p) => p.id === router?.providerId);

  function apply(model?: IntentModel) {
    try {
      save(model);
      setDraft(undefined);
      toast.success(model ? "已保存意图识别模型" : "意图识别已跟随当前模型");
    } catch {
      toast.error("无法保存意图识别设置");
    }
  }
  return (
    <SettingsSection title="意图识别模型">
      <SettingsCard>
        <div className="space-y-3 px-4 py-3">
          <div className="flex flex-wrap items-center gap-2">
            <p className="min-w-0 flex-1 truncate font-medium text-ink">
              {!router
                ? "跟随当前模型"
                : current
                  ? current.displayName + " · " + router.modelId
                  : "服务不可用，暂用本地规则"}
            </p>
            {router && (
              <button type="button" onClick={() => apply()} className={uiButton.secondary}>
                跟随当前模型
              </button>
            )}
            {!draft && first && (
              <button
                type="button"
                className={uiButton.secondary}
                onClick={() =>
                  setDraft(current && router ? router : { providerId: first.id, modelId: "" })
                }
              >
                {router ? "更换识别模型" : "单独设置"}
              </button>
            )}
          </div>
          <p className="text-[11px] leading-relaxed text-secondary">
            支持工具调用的模型会在聊天中直接判断。其他模型发送消息时，识别服务仅收到本次文字、参考时间和时区。引用会话时仅发送任务文字。单独识别可能产生费用，聊天和定时执行仍用原模型。
          </p>
          {draft && (
            <>
              <ModelPicker
                configuredOnly
                labelPrefix="意图识别 · "
                providers={providers}
                selectedProviderId={draft.providerId}
                modelId={draft.modelId}
                setSelectedProviderId={(providerId) => setDraft({ providerId, modelId: "" })}
                setModelId={(modelId) => setDraft((prev) => prev && { ...prev, modelId })}
                onCatalogChange={onCatalogChange}
              />
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  className={uiButton.primary}
                  disabled={
                    !available.some((p) => p.id === draft.providerId) ||
                    !draft.modelId.trim() ||
                    new TextEncoder().encode(draft.modelId.trim()).length > 256
                  }
                  onClick={() =>
                    apply({ providerId: draft.providerId, modelId: draft.modelId.trim() })
                  }
                >
                  保存识别模型
                </button>
                <button
                  type="button"
                  className={uiButton.secondary}
                  onClick={() => setDraft(undefined)}
                >
                  取消
                </button>
              </div>
            </>
          )}
        </div>
      </SettingsCard>
    </SettingsSection>
  );
}
