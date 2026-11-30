import type { RpcOutput } from "@kipivo/protocol";
import { Input } from "@kipivo/ui";
import { useMessages } from "../shared";

export function TurnRuntimeFields({
  bot,
  executor,
  model,
  disabled,
  onExecutor,
  onModel,
}: {
  bot: RpcOutput["bots"]["get"];
  executor: string;
  model: string;
  disabled: boolean;
  onExecutor: (executor: string) => void;
  onModel: (model: string) => void;
}) {
  const { t } = useMessages();
  return (
    <details>
      <summary className="w-fit cursor-pointer rounded-control text-xs font-semibold text-muted-foreground focus-visible:outline focus-visible:outline-primary">
        {t("bot.turnRuntime")}
      </summary>
      <fieldset className="mt-2 grid gap-2 sm:grid-cols-2" disabled={disabled}>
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
    </details>
  );
}
