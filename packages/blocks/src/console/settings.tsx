import { useLocale, useSetLocale } from "@kipivo/i18n";
import { language } from "@kipivo/i18n/messages";
import { isLocale } from "@kipivo/i18n/runtime";
import { approvalMode, thinkingLevel, type RpcOutput } from "@kipivo/protocol";
import { Button, Card, Input, Notice, Tabs } from "@kipivo/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, useSyncExternalStore } from "react";
import { saveDownloadedFile } from "../attachments";
import { consolePaths } from "../console-paths";
import { useMessages } from "../shared";
import { AccountSecurity } from "./account-security";
import { AppearanceSelect } from "./appearance";
import { BillingSettings } from "./billing-settings";
import { useConsole } from "./context";
import { DiagnosticsSetting } from "./diagnostics";
import { ProjectPathRules } from "./project-path-rules";
import { FocusedMemory, focusId } from "./search-focus";
import { ModelCredentials } from "./settings-credentials";
import { control, SettingsField } from "./settings-field";
import { WorkspaceRules } from "./settings-rules";
import { SnippetSettings } from "./snippets";
import { UsageSettings } from "./usage-settings";
import { WorkspaceMembers } from "./workspace-members";

type Preferences = RpcOutput["settings"]["get"];
type Credential = RpcOutput["settings"]["listCredentials"][number];
export const settingsKey = ["settings"] as const;

const sections = ["general", "team", "billing", "security", "models", "data"] as const;
type Section = (typeof sections)[number];
const media = "(min-width: 64rem)";
const subscribe = (update: () => void) => {
  const query = window.matchMedia(media);
  query.addEventListener("change", update);
  return () => query.removeEventListener("change", update);
};
const activeOrientation = () => (window.matchMedia(media).matches ? "vertical" : "horizontal");
const serverOrientation = () => "horizontal" as const;
const panel = "min-w-0 space-y-4";

export function AccountSettings({ workspaceId, focus }: { workspaceId: string; focus?: string }) {
  const { client } = useConsole();
  const { t } = useMessages();
  const scope = useQuery(client.queries.workspaces()).data?.find(({ id }) => id === workspaceId);
  const canManage = scope?.role === "owner";
  const isTeam = scope?.isPersonal === false;
  const memoryId = focusId(focus, "memory");
  const [section, setSection] = useState<Section>(memoryId ? "data" : "general");
  const orientation = useSyncExternalStore(subscribe, activeOrientation, serverOrientation);
  const cache = useQueryClient();
  const preferences = useQuery({
    queryKey: [...settingsKey, workspaceId],
    queryFn: ({ signal }) => client.rpc.settings.get({ workspaceId }, { signal }),
  });
  const credentials = useQuery({
    queryKey: [...settingsKey, "credentials"],
    queryFn: ({ signal }) => client.rpc.settings.listCredentials({}, { signal }),
  });
  const refresh = () => cache.invalidateQueries({ queryKey: settingsKey });

  return (
    <section className="mx-auto grid w-full min-w-0 max-w-6xl gap-5">
      <h1 className="text-3xl font-semibold tracking-tight">{t("settings.title")}</h1>
      <Tabs.Root
        value={isTeam || section !== "team" ? section : "general"}
        onValueChange={setSection}
        orientation={orientation}
        className="grid min-w-0 items-start gap-4 data-vertical:grid-cols-[12rem_minmax(0,1fr)] data-vertical:gap-6"
      >
        <Tabs.List
          aria-label={t("settings.title")}
          className="max-w-full overflow-x-auto rounded-panel border border-line bg-panel p-1 no-scrollbar data-vertical:sticky data-vertical:top-4"
        >
          {sections
            .filter((key) => key !== "team" || isTeam)
            .map((key) => (
              <Tabs.Tab
                key={key}
                value={key}
                className="text-start data-active:bg-raised data-vertical:w-full"
              >
                {t(`settings.section.${key}`)}
              </Tabs.Tab>
            ))}
          <Tabs.Indicator />
        </Tabs.List>
        <Tabs.Panel value="general" className={panel}>
          <Card className="grid gap-4 p-4">
            <h2 className="font-semibold">{t("settings.section.general")}</h2>
            <div className="flex flex-wrap items-end gap-4">
              <AppearanceSelect />
              <SettingsLanguage />
              <DiagnosticsSetting />
            </div>
          </Card>
          {(preferences.isError || credentials.isError) && <Notice>{t("settings.failed")}</Notice>}
          {preferences.data && credentials.data && (
            <>
              <PreferencesForm
                key={"account:" + JSON.stringify(preferences.data.account)}
                account
                workspaceId={workspaceId}
                defaults={preferences.data.account}
                credentials={credentials.data}
                refresh={refresh}
              />
              {canManage && (
                <PreferencesForm
                  key={"workspace:" + JSON.stringify(preferences.data.workspace)}
                  workspaceId={workspaceId}
                  defaults={preferences.data.workspace}
                  credentials={scope.isPrimaryOwner ? credentials.data : []}
                  refresh={refresh}
                />
              )}
            </>
          )}
        </Tabs.Panel>
        {isTeam && (
          <Tabs.Panel value="team" className={panel}>
            <WorkspaceMembers workspaceId={workspaceId} />
          </Tabs.Panel>
        )}
        <Tabs.Panel value="billing" className={panel}>
          <BillingSettings workspaceId={workspaceId} />
          <UsageSettings workspaceId={workspaceId} />
        </Tabs.Panel>
        <Tabs.Panel value="security" className={panel}>
          <AccountSecurity workspaceId={workspaceId} />
        </Tabs.Panel>
        <Tabs.Panel value="models" className={panel}>
          {credentials.isError && <Notice>{t("settings.failed")}</Notice>}
          {credentials.data && (
            <ModelCredentials credentials={credentials.data} refresh={refresh} />
          )}
          <WorkspaceRules workspaceId={workspaceId} />
          <SettingsProjectRules workspaceId={workspaceId} />
          <SnippetSettings workspaceId={workspaceId} />
        </Tabs.Panel>
        <Tabs.Panel value="data" className={panel}>
          {memoryId && <FocusedMemory workspaceId={workspaceId} memoryId={memoryId} />}
          <WorkspaceBackup workspaceId={workspaceId} canExport={canManage} />
        </Tabs.Panel>
      </Tabs.Root>
    </section>
  );
}

function SettingsLanguage() {
  const locale = useLocale();
  const setLocale = useSetLocale();
  return (
    <SettingsField label={language({}, { locale })}>
      {(id) => (
        <select
          id={id}
          className={control}
          value={locale}
          onChange={(event) => {
            const value = event.currentTarget.value;
            if (isLocale(value)) setLocale(value);
          }}
        >
          <option value="en" lang="en">
            English
          </option>
          <option value="zh" lang="zh">
            简体中文
          </option>
        </select>
      )}
    </SettingsField>
  );
}

function SettingsProjectRules({ workspaceId }: { workspaceId: string }) {
  const {
    client,
    navigation: { Link },
  } = useConsole();
  const { t } = useMessages();
  const { data: projects = [] } = useQuery(client.queries.projects(workspaceId));
  const [projectId, setProjectId] = useState<string>();
  const project = projects.find(({ id }) => id === projectId) ?? projects[0];
  return (
    <>
      <Card className="grid gap-3 p-4">
        <Link
          href={consolePaths.integrations(workspaceId)}
          className="w-fit font-semibold text-info underline-offset-4 hover:underline"
        >
          {t("connectors.catalog")}
        </Link>
        {project && (
          <SettingsField label={t("command.project")}>
            {(id) => (
              <select
                id={id}
                value={project.id}
                className={control}
                onChange={(event) => setProjectId(event.currentTarget.value)}
              >
                {projects.map(({ id, name }) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </select>
            )}
          </SettingsField>
        )}
      </Card>
      {project && (
        <ProjectPathRules key={project.id} workspaceId={workspaceId} projectId={project.id} />
      )}
    </>
  );
}

function WorkspaceBackup({ workspaceId, canExport }: { workspaceId: string; canExport: boolean }) {
  const { client } = useConsole();
  const { t } = useMessages();
  const backup = useMutation({
    mutationFn: async () => {
      const file = await client.exportWorkspace(workspaceId);
      saveDownloadedFile(await file.blob(), "kipivo-" + workspaceId + ".json");
    },
  });
  return (
    <Card className="grid gap-3 p-4">
      <h2 className="font-semibold">{t("backup.title")}</h2>
      <p className="text-sm text-muted-foreground">{t("backup.disclosure")}</p>
      {canExport ? (
        <Button
          className="justify-self-start"
          disabled={backup.isPending}
          onClick={() => backup.mutate()}
        >
          {t("backup.download")}
        </Button>
      ) : (
        <p className="text-sm text-muted-foreground">{t("settings.ownerExport")}</p>
      )}
      {backup.isError && <Notice>{t("settings.failed")}</Notice>}
    </Card>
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
      className="grid min-w-0 gap-4 rounded-panel border border-line bg-panel p-4 shadow-card"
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
