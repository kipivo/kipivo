import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { Button, Disclosure } from "@kipivo/ui";
import { useId, useState, type FormEvent } from "react";
import { selectClass, SettingsError, SettingsField } from "../settings-primitives";
import { useAction } from "@kipivo/diff/shared";
import { useConsole } from "./context";

export function GitHubForm({
  workspaceId,
  refresh,
}: {
  workspaceId: string;
  refresh: () => Promise<void>;
}) {
  const { client } = useConsole();
  const { t } = useLocale();
  const action = useAction();
  const id = useId();
  const [accountLabel, setAccountLabel] = useState("");
  const [token, setToken] = useState("");

  async function connect(event: FormEvent) {
    event.preventDefault();
    if (
      await action.perform(async () => {
        await client.rpc.mcp.connect({
          workspaceId,
          provider: "github",
          accountLabel: accountLabel.trim(),
          token: token.trim(),
        });
      })
    ) {
      setAccountLabel("");
      setToken("");
      await refresh();
    }
  }

  return (
    <Disclosure
      className="rounded-panel border border-border p-4"
      summaryId={id}
      summaryClassName="font-semibold"
      summary={t(m.mcpConnectGithub)}
    >
      <form
        aria-labelledby={id}
        onSubmit={(event) => void connect(event)}
        className="mt-3 grid gap-3"
      >
        <SettingsField label={t(m.mcpAccountLabel)}>
          {(props) => (
            <input
              {...props}
              className={selectClass}
              value={accountLabel}
              onChange={(event) => setAccountLabel(event.target.value)}
              required
              maxLength={180}
            />
          )}
        </SettingsField>
        <SettingsField label={t(m.mcpGithubToken)}>
          {(props) => (
            <input
              {...props}
              className={selectClass}
              value={token}
              onChange={(event) => setToken(event.target.value)}
              required
              type="password"
              autoComplete="off"
              maxLength={512}
            />
          )}
        </SettingsField>
        <SettingsError error={action.error} />
        <Button
          type="submit"
          variant="primary"
          className="justify-self-start"
          disabled={action.pending}
        >
          {t(m.mcpConnectGithub)}
        </Button>
      </form>
    </Disclosure>
  );
}
