import { DiagnosticsSetting } from "./diagnostics";
import { UsageSettings } from "./usage-settings";
import { BillingSettings } from "./billing-settings";
import { saveDownloadedFile } from "../attachments";
import { FocusedMemory, focusId } from "./search-focus";
import { SnippetSettings } from "./snippets";
import { settingsMonth, settingsToday, settingsWorkspaceToday } from "@kipivo/i18n/messages";
import { approvalMode, thinkingLevel, type RpcOutput } from "@kipivo/protocol";
import { Button, Input, Notice } from "@kipivo/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMessages } from "../shared";
import { AccountSecurity } from "./account-security";
import { AppearanceSelect } from "./appearance";
import { useConsole } from "./context";
import { ModelCredentials } from "./settings-credentials";
import { control, SettingsField } from "./settings-field";
import { WorkspaceMembers } from "./workspace-members";
import { WorkspaceRules } from "./settings-rules";

type Preferences = RpcOutput["settings"]["get"];
type Credential = RpcOutput["settings"]["listCredentials"][number];
export const settingsKey = ["settings"] as const;
export function AccountSettings({ workspaceId, focus }: { workspaceId: string; focus?: string }) {
  const { client } = useConsole();
  const { t, locale } = useMessages();
  const workspaces = useQuery(client.queries.workspaces());
  const scope = workspaces.data?.find(({ id }) => id === workspaceId);
  const canManage = scope?.role === undefined || scope.role === "owner";
  const primary = scope?.isPrimaryOwner !== false;
  const memoryId = focusId(focus, "memory");
  const backup = useMutation({
    mutationFn: async () => {
      const file = await client.exportWorkspace(workspaceId);
      saveDownloadedFile(await file.blob(), "kipivo-" + workspaceId + ".json");
    },
  });
  const cache = useQueryClient();
  const preferences = useQuery({
    queryKey: [...settingsKey, workspaceId],
    queryFn: ({ signal }) => client.rpc.settings.get({ workspaceId }, { signal }),
  });
  const credentials = useQuery({
    queryKey: [...settingsKey, "credentials"],
    queryFn: ({ signal }) => client.rpc.settings.listCredentials({}, { signal }),
  });
  const usage = useQuery({
    queryKey: [...settingsKey, workspaceId, "usage"],
    queryFn: ({ signal }) => client.rpc.settings.usage({ workspaceId }, { signal }),
  });
  const bots = useQuery(client.queries.bots(workspaceId));
  const refresh = () => cache.invalidateQueries({ queryKey: settingsKey });
  const currency = new Intl.NumberFormat(locale, { style: "currency", currency: "USD" });
  const format = (cents: number) => currency.format(cents / 100);
  return (
    <section className="mx-auto grid w-full max-w-4xl gap-5">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <h1 className="text-2xl font-semibold">{t("settings.title")}</h1>
        <div className="flex flex-wrap items-center gap-3">
          <DiagnosticsSetting />
          <AppearanceSelect />
        </div>
      </div>
      {preferences.isError || credentials.isError ? <Notice>{t("settings.failed")}</Notice> : null}
      {preferences.data && credentials.data && (
        <>
          <PreferencesForm
            key={`account:${JSON.stringify(preferences.data.account)}`}
            account
            workspaceId={workspaceId}
            defaults={preferences.data.account}
            credentials={credentials.data}
            refresh={refresh}
          />
          {canManage && (
            <PreferencesForm
              key={`workspace:${JSON.stringify(preferences.data.workspace)}`}
              workspaceId={workspaceId}
              defaults={preferences.data.workspace}
              credentials={primary ? credentials.data : []}
              refresh={refresh}
            />
          )}
        </>
      )}
      {memoryId && <FocusedMemory workspaceId={workspaceId} memoryId={memoryId} />}
      <BillingSettings key={`billing:${workspaceId}`} workspaceId={workspaceId} />
      <UsageSettings workspaceId={workspaceId} />
      <WorkspaceMembers key={`members:${workspaceId}`} workspaceId={workspaceId} />
      <AccountSecurity workspaceId={workspaceId} />
      {canManage && (
        <section className="grid gap-2 rounded-panel border border-line p-4">
          <h2 className="font-semibold">{t("backup.title")}</h2>
          <p className="text-sm text-muted-foreground">{t("backup.disclosure")}</p>
          <Button
            className="justify-self-start"
            disabled={backup.isPending}
            onClick={() => backup.mutate()}
          >
            {t("backup.download")}
          </Button>
          {backup.isError && (
            <p role="alert" className="text-sm text-danger">
              {t("settings.failed")}
            </p>
          )}
        </section>
      )}
      <SnippetSettings workspaceId={workspaceId} />
      <WorkspaceRules workspaceId={workspaceId} />
      {credentials.data && <ModelCredentials credentials={credentials.data} refresh={refresh} />}
      <section className="grid gap-3 rounded-panel border p-4">
        <h2 className="font-semibold">{t("settings.usage")}</h2>
        {usage.isError && <Notice>{t("settings.failed")}</Notice>}
        {usage.data && (
          <>
            <ul className="grid gap-2 text-sm sm:grid-cols-3">
              <li>{settingsToday({ amount: format(usage.data.todayCents) }, { locale })}</li>
              <li>{settingsMonth({ amount: format(usage.data.monthCents) }, { locale })}</li>
              <li>
                {settingsWorkspaceToday(
                  { amount: format(usage.data.workspaceTodayCents) },
                  { locale },
                )}
              </li>
            </ul>
            {usage.data.models.length ? (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead>
                    <tr className="border-b">
                      <th scope="col">Bot</th>
                      <th scope="col">{t("settings.modelColumn")}</th>
                      <th scope="col">{t("settings.tokenColumn")}</th>
                      <th scope="col">{t("settings.costColumn")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {usage.data.models.map((item) => (
                      <tr key={`${item.botId}:${item.model}`} className="border-b last:border-0">
                        <td className="py-2">
                          {item.botId
                            ? (bots.data?.find((bot) => bot.id === item.botId)?.name ?? item.botId)
                            : t("settings.noBot")}
                        </td>
                        <td>{item.model}</td>
                        <td>
                          {item.inputTokens.toLocaleString(locale)} /{" "}
                          {item.outputTokens.toLocaleString(locale)}
                        </td>
                        <td>{format(item.estimatedCents)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">{t("settings.noUsage")}</p>
            )}
          </>
        )}
      </section>
    </section>
  );
}

function PreferencesForm({
  account,
  workspaceId,
  defaults,
  credentials,
  refresh,
}: {
  account?: boolean;
  workspaceId: string;
  defaults: Preferences["workspace"] | Preferences["account"];
  credentials: Credential[];
  refresh: () => Promise<void>;
}) {
  const { client } = useConsole();
  const { t } = useMessages();
  const save = useMutation({
    mutationFn: (form: FormData) => {
      const value = (key: string) => String(form.get(key) ?? "").trim() || null;
      const cents = (key: string) => (value(key) === null ? null : Number(value(key)));
      const fields = {
        credentialId: value("credential"),
        defaultModel: value("model"),
        defaultThinkingLevel: thinkingLevel.safeParse(value("thinking")).data ?? null,
        defaultApprovalMode: approvalMode.safeParse(value("approval")).data ?? null,
        dailySpendLimitCents: cents("daily"),
      };
      return account
        ? client.rpc.settings.saveAccount({ ...fields, monthlySpendLimitCents: cents("monthly") })
        : client.rpc.settings.saveWorkspace({ ...fields, workspaceId });
    },
    onSuccess: refresh,
  });
  return (
    <form
      className="grid gap-4 rounded-panel border p-4"
      onSubmit={(event) => {
        event.preventDefault();
        save.mutate(new FormData(event.currentTarget));
      }}
    >
      <h2 className="font-semibold">{t(account ? "settings.account" : "settings.workspace")}</h2>
      <div className="grid gap-3 sm:grid-cols-2">
        <SettingsField label={t("settings.credential")}>
          {(id) => (
            <select
              id={id}
              name="credential"
              className={control}
              defaultValue={defaults.credentialId ?? ""}
            >
              <option value="">{t("settings.inherit")}</option>
              {credentials.map(({ id, label, keyHint }) => (
                <option key={id} value={id}>
                  {label} {keyHint}
                </option>
              ))}
            </select>
          )}
        </SettingsField>
        <SettingsField label={t("settings.model")}>
          {(id) => <Input id={id} name="model" defaultValue={defaults.defaultModel ?? ""} />}
        </SettingsField>
        <SettingsField label={t("settings.thinking")}>
          {(id) => (
            <select
              id={id}
              name="thinking"
              className={control}
              defaultValue={defaults.defaultThinkingLevel ?? ""}
            >
              <option value="">{t("settings.inherit")}</option>
              {thinkingLevel.options.map((option) => (
                <option key={option} value={option}>
                  {t(`settings.${option}`)}
                </option>
              ))}
            </select>
          )}
        </SettingsField>
        <SettingsField label={t("settings.approval")}>
          {(id) => (
            <select
              id={id}
              name="approval"
              className={control}
              defaultValue={defaults.defaultApprovalMode ?? ""}
            >
              <option value="">{t("settings.inherit")}</option>
              {approvalMode.options.map((option) => (
                <option key={option} value={option}>
                  {t(`settings.${option}`)}
                </option>
              ))}
            </select>
          )}
        </SettingsField>
        <SettingsField label={t("settings.daily")}>
          {(id) => (
            <Input
              type="number"
              min="0"
              max="10000000"
              id={id}
              name="daily"
              defaultValue={defaults.dailySpendLimitCents ?? ""}
            />
          )}
        </SettingsField>
        {"monthlySpendLimitCents" in defaults && (
          <SettingsField label={t("settings.monthly")}>
            {(id) => (
              <Input
                type="number"
                min="0"
                max="10000000"
                id={id}
                name="monthly"
                defaultValue={defaults.monthlySpendLimitCents ?? ""}
              />
            )}
          </SettingsField>
        )}
      </div>
      <p className="text-sm text-muted-foreground">{t("settings.budgetHint")}</p>
      {save.isError && <Notice>{t("settings.failed")}</Notice>}
      <Button type="submit" className="justify-self-start" disabled={save.isPending}>
        {t("settings.save")}
      </Button>
    </form>
  );
}
