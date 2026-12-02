import type { RpcOutput } from "@kipivo/protocol";
import { Button, Disclosure, Input, Popover, PopoverContent, PopoverTrigger } from "@kipivo/ui";
import { Icon, SlidersHorizontalIcon } from "@kipivo/ui/icons";
import { useMessages } from "../shared";

type TurnRuntimeProps = {
  bot: RpcOutput["bots"]["get"];
  executor: string;
  model: string;
  disabled: boolean;
  onExecutor: (executor: string) => void;
  onModel: (model: string) => void;
};

function RuntimeInputs({ bot, executor, model, disabled, onExecutor, onModel }: TurnRuntimeProps) {
  const { t } = useMessages();
  return (
    <fieldset className="grid gap-2.5 sm:grid-cols-2" disabled={disabled}>
      <label className="grid gap-1 text-xs font-semibold">
        {t("command.executor")}
        <Input
          size="sm"
          placeholder={bot.defaultExecutor}
          maxLength={80}
          value={executor}
          onChange={(event) => onExecutor(event.target.value)}
        />
      </label>
      <label className="grid gap-1 text-xs font-semibold">
        {t("command.model")}
        <Input
          size="sm"
          placeholder={bot.defaultModel ?? t("command.defaultModel")}
          maxLength={200}
          value={model}
          onChange={(event) => onModel(event.target.value)}
        />
      </label>
    </fieldset>
  );
}

export function TurnRuntimeFields(props: TurnRuntimeProps) {
  const { t } = useMessages();
  return (
    <Disclosure
      summaryClassName="w-fit text-xs font-semibold text-muted-foreground"
      summary={t("bot.turnRuntime")}
    >
      <div className="mt-2">
        <RuntimeInputs {...props} />
      </div>
    </Disclosure>
  );
}

export function TurnRuntimePopover(props: TurnRuntimeProps) {
  const { t } = useMessages();
  const label = t("bot.turnRuntime");
  const customized = Boolean(props.executor.trim() || props.model.trim());
  const summary = [props.executor.trim(), props.model.trim()].filter(Boolean).join(" / ");
  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button
            type="button"
            size="sm"
            variant={customized ? "secondary" : "ghost"}
            disabled={props.disabled}
            aria-label={label}
            title={label}
            className={
              customized
                ? "max-w-44 gap-1.5 text-xs"
                : "size-8 px-0 text-muted-foreground hover:text-foreground"
            }
          >
            <Icon icon={SlidersHorizontalIcon} size={15} aria-hidden className="shrink-0" />
            {customized && <span className="truncate font-mono">{summary}</span>}
          </Button>
        }
      />
      <PopoverContent side="top" align="start" className="w-80 p-3.5">
        <p className="mb-2.5 text-xs font-semibold text-foreground">{label}</p>
        <RuntimeInputs {...props} />
      </PopoverContent>
    </Popover>
  );
}
