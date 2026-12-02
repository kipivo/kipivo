import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import type { RpcOutput } from "@kipivo/protocol";
import { Button, Input, Popover, PopoverContent, PopoverTrigger } from "@kipivo/ui";
import { Icon, SlidersHorizontalIcon } from "@kipivo/ui/icons";
import type { ReactNode } from "react";

type TurnRuntimeProps = {
  bot: RpcOutput["bots"]["get"];
  executor: string;
  model: string;
  disabled: boolean;
  onExecutor: (executor: string) => void;
  onModel: (model: string) => void;
};

function RuntimeInputs({ bot, executor, model, disabled, onExecutor, onModel }: TurnRuntimeProps) {
  const { t } = useLocale();
  return (
    <fieldset className="grid gap-2.5 sm:grid-cols-2" disabled={disabled}>
      <label className="grid gap-1 text-xs font-semibold">
        {t(m.commandExecutor)}
        <Input
          size="sm"
          placeholder={bot.defaultExecutor}
          maxLength={80}
          value={executor}
          onChange={(event) => onExecutor(event.target.value)}
        />
      </label>
      <label className="grid gap-1 text-xs font-semibold">
        {t(m.commandModel)}
        <Input
          size="sm"
          placeholder={bot.defaultModel ?? t(m.commandDefaultModel)}
          maxLength={200}
          value={model}
          onChange={(event) => onModel(event.target.value)}
        />
      </label>
    </fieldset>
  );
}

export function TurnRuntimePopover({
  children,
  summary,
  ...props
}: TurnRuntimeProps & { children?: ReactNode; summary: string }) {
  const { t } = useLocale();
  const label = t(m.botTurnRuntime);
  const customized = Boolean(props.executor.trim() || props.model.trim());
  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button
            type="button"
            size="sm"
            variant={customized ? "subtle" : "ghost"}
            disabled={props.disabled}
            aria-label={label}
            title={summary}
            className="min-w-0 gap-1.5 px-2 text-xs text-muted-foreground hover:text-foreground"
          >
            <Icon icon={SlidersHorizontalIcon} size={15} aria-hidden className="shrink-0" />
            <span className="hidden max-w-32 truncate @sm:inline">{summary}</span>
          </Button>
        }
      />
      <PopoverContent side="top" align="end" className="grid w-80 gap-3 p-3.5">
        <p className="text-xs font-semibold text-foreground">{label}</p>
        {children}
        <RuntimeInputs {...props} />
      </PopoverContent>
    </Popover>
  );
}
