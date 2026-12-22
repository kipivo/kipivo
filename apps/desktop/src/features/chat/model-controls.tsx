import { useTranslations } from "@kipivo/i18n/desktop";
import { Zap } from "lucide-react";
import { useId, useRef, useState } from "react";
import {
  effortNames,
  providerName,
  sourceKey,
  type ChatModel,
  type ModelSelection,
} from "../../lib/agent.js";
import { Permissions, type AccessProps } from "./access-button.js";
import { ModelIcon } from "./model-icon.js";
import { useDeferredPopup } from "./use-deferred-popup.js";

const loadPicker = () => import("./model-picker.js");

export type ModelControlsProps = {
  models: ChatModel[];
  refreshing: boolean;
  refreshModels: () => Promise<void>;
  selection: ModelSelection;
  onChange: (selection: ModelSelection) => void;
  onManageProviders: () => void;
  hasHistory: boolean;
  permissions: AccessProps;
};

export function shortName(name: string) {
  return name.replace(/^GPT-(\d[\d.]*)(?:-| |$)/, "$1 ").trim();
}

export function useModelLabels() {
  const t = useTranslations("app");
  function name(model: ChatModel) {
    if (model.name) return model.name;
    if (model.kind === "pi") return t("models.local");
    if (model.kind === "acp") return t("models.external");
    return t("models.primary");
  }
  function source(model: ChatModel) {
    if (model.kind === "pi" && model.provider === "openai-codex")
      return "OpenAI · " + t("models.local");
    return providerName(model) || name(model);
  }
  function levelName(model: ChatModel, level: ModelSelection["effort"]) {
    if (level === null) return t("models.default");
    return model.kind === "pi" && level === "none" ? t("models.off") : effortNames[level];
  }
  return { t, name, source, levelName };
}

export function ModelControls(props: ModelControlsProps) {
  const { selection, permissions } = props;
  const { t, name, source, levelName } = useModelLabels();
  const [open, setOpen] = useState(false);
  const { trigger, Popup: Picker } = useDeferredPopup(loadPicker, open, setOpen);
  const wasOpen = useRef(false);
  const popupId = useId();
  const ambiguous = props.models.some(
    (item) =>
      sourceKey(item) !== sourceKey(selection.model) && name(item) === name(selection.model),
  );
  const label =
    shortName(name(selection.model)) + (ambiguous ? " · " + source(selection.model) : "");
  const effort = selection.effort && levelName(selection.model, selection.effort);
  const description = [label, effort, selection.fast && t("models.fast")].filter(Boolean).join(" ");
  return (
    <>
      <button
        type="button"
        disabled={permissions.disabled}
        className="tool min-w-0 gap-1.25 px-1.5 text-ink aria-expanded:bg-hover aria-busy:cursor-progress disabled:opacity-60 [&>svg]:size-4"
        ref={trigger}
        aria-haspopup="dialog"
        aria-expanded={open && !!Picker}
        aria-busy={open && !Picker}
        aria-controls={open && Picker ? popupId : undefined}
        aria-label={t("models.current", { name: description })}
        title={description}
        // The anchored popover may dismiss on pointer down, before the click.
        onPointerDown={() => {
          wasOpen.current = open;
        }}
        onClick={(event) => setOpen(event.detail === 0 ? !open : !wasOpen.current)}
      >
        <ModelIcon model={selection.model} />
        <span className="truncate">{label}</span>
        {effort && <span className="font-normal text-secondary max-[540px]:hidden">{effort}</span>}
        {selection.fast && <Zap className="fill-current text-amber-500" />}
      </button>
      <Permissions selection={selection} permissions={permissions} compact />
      {open && Picker && (
        <Picker {...props} anchor={trigger} id={popupId} dismiss={() => setOpen(false)} />
      )}
    </>
  );
}
