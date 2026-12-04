import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { keys } from "@kipivo/client/react";
import { Badge, Button } from "@kipivo/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { useAction } from "@kipivo/diff/shared";
import { useConsole } from "@kipivo/blocks";
import {
  SettingsError,
  SettingsListStatus,
  SettingsSection,
  type Bot,
} from "@kipivo/blocks/chat-support";

const scopes = ["local", "team", "private"] as const;
type Scope = (typeof scopes)[number];
const scopeCopy = {
  local: { label: m.computerLocal, hint: m.computerLocalHint },
  team: { label: m.computerTeam, hint: m.computerTeamHint },
  private: { label: m.computerPrivate, hint: m.computerPrivateHint },
};
const stateLabels = {
  suspended: m.computerStateSuspended,
  starting: m.computerStateStarting,
  running: m.computerStateRunning,
  failed: m.computerStateFailed,
};

export function BotComputerSettings({ bot }: { bot: Bot }) {
  const { client } = useConsole();
  const { t } = useLocale();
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
    <SettingsSection title={t(m.botSettingsComputer)} description={t(m.botSettingsComputerHint)}>
      <SettingsListStatus
        pending={computers.isPending}
        error={computers.error}
        retry={() => void computers.refetch()}
      />
      {computers.isSuccess && bot.sandboxComputerId && !computer && (
        <p role="status" className="text-sm text-muted-foreground">
          {t(m.computerUnavailable)}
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
            <legend className="sr-only">{t(m.botSettingsComputer)}</legend>
            {scopes.map((scope) => (
              <div
                key={scope}
                className="grid grid-cols-[1rem_minmax(0,1fr)] items-start gap-3 rounded-control border border-border px-3 py-2.5 has-checked:bg-muted/50"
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
                    {t(scopeCopy[scope].label)}
                    {scope === current && <Badge tone="info">{t(m.computerSelected)}</Badge>}
                  </label>
                  <p id={`${formId}-${scope}-hint`} className="text-sm text-muted-foreground">
                    {t(scopeCopy[scope].hint)}
                  </p>
                  {scope === current && computer && (
                    <p className="text-sm text-muted-foreground">
                      {computer.name} · {t(stateLabels[computer.state])}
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
            {t(action.pending ? m.botSettingsSaving : m.botSettingsSave)}
          </Button>
        </form>
      )}
    </SettingsSection>
  );
}
