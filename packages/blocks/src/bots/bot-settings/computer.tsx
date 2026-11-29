import { keys } from "@kipivo/client/react";
import { Badge, Button } from "@kipivo/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { useAction, useMessages } from "../../shared";
import { useWorkbench } from "../../workbench";
import { SettingsError, SettingsListStatus, SettingsSection, type Bot } from "./shared";

const scopes = ["local", "team", "private"] as const;
type Scope = (typeof scopes)[number];

export function BotComputerSettings({ bot }: { bot: Bot }) {
  const { client } = useWorkbench();
  const { t } = useMessages();
  const cache = useQueryClient();
  const action = useAction();
  const formId = useId();
  const [draft, setDraft] = useState<Scope>();
  const computers = useQuery({
    queryKey: [...keys.workspace(bot.workspaceId), "sandbox-computers"],
    queryFn: ({ signal }) => client.rpc.sandbox.list({ workspaceId: bot.workspaceId }, { signal }),
  });
  const computer = computers.data?.find(({ id }) => id === bot.sandboxComputerId);
  const current = bot.sandboxComputerId ? computer?.scope : "local";
  const selected = draft ?? current;

  function configure() {
    if (!selected || selected === current) return;
    void action.perform(async () => {
      const updated = await client.rpc.sandbox.configure({ botId: bot.id, scope: selected });
      cache.setQueryData(client.queries.bot(bot.workspaceId, bot.id).queryKey, {
        ...bot,
        sandboxComputerId: updated?.id ?? null,
      });
      await cache.invalidateQueries({ queryKey: keys.workspace(bot.workspaceId) });
      setDraft(undefined);
    });
  }

  return (
    <SettingsSection title="botSettings.computer" description="botSettings.computerHint">
      <SettingsListStatus
        pending={computers.isPending}
        error={computers.error}
        retry={() => void computers.refetch()}
      />
      {computers.isSuccess && bot.sandboxComputerId && !computer && (
        <p role="status" className="text-sm text-muted-foreground">
          {t("computer.unavailable")}
        </p>
      )}
      {computers.isSuccess && (
        <form
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            configure();
          }}
        >
          <fieldset className="grid gap-2" disabled={action.pending}>
            <legend className="sr-only">{t("botSettings.computer")}</legend>
            {scopes.map((scope) => (
              <div
                key={scope}
                className="grid grid-cols-[1rem_minmax(0,1fr)] items-start gap-3 rounded-control border border-line px-3 py-2.5 has-checked:bg-raised/50"
              >
                <input
                  type="radio"
                  id={`${formId}-${scope}`}
                  name="scope"
                  value={scope}
                  checked={scope === selected}
                  onChange={() => setDraft(scope)}
                  aria-describedby={`${formId}-${scope}-hint`}
                  className="mt-1 size-4 accent-primary"
                />
                <div className="grid gap-1">
                  <label
                    htmlFor={`${formId}-${scope}`}
                    className="flex flex-wrap items-center gap-2 text-sm font-medium"
                  >
                    {t(`computer.${scope}`)}
                    {scope === current && <Badge tone="info">{t("computer.selected")}</Badge>}
                  </label>
                  <p id={`${formId}-${scope}-hint`} className="text-sm text-muted-foreground">
                    {t(`computer.${scope}Hint`)}
                  </p>
                  {scope === current && computer && (
                    <p className="text-sm text-muted-foreground">
                      {computer.name} · {t(`computer.state.${computer.state}`)}
                    </p>
                  )}
                </div>
              </div>
            ))}
          </fieldset>
          <SettingsError error={action.error} />
          <Button
            type="submit"
            variant="primary"
            className="justify-self-end"
            disabled={!selected || selected === current || action.pending}
          >
            {t(action.pending ? "botSettings.saving" : "botSettings.save")}
          </Button>
        </form>
      )}
    </SettingsSection>
  );
}
