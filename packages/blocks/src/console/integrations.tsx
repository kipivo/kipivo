import type { RpcOutput } from "@kipivo/protocol";
import { Button } from "@kipivo/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState, type FormEvent } from "react";
import {
  RemoveSetting,
  selectClass,
  SettingsError,
  SettingsField,
  SettingsListStatus,
} from "../bots/bot-settings/shared";
import { useAction, useMessages } from "../shared";
import { useConsole } from "./context";
import { Title } from "./presentation";

type Connector = "sentry" | "linear" | "notion" | "github" | "postgres";
const connectorTemplates = {
  sentry: { name: "Sentry", endpoint: "https://mcp.sentry.dev/mcp" },
  linear: { name: "Linear", endpoint: "https://mcp.linear.app/mcp" },
  notion: { name: "Notion", endpoint: "https://mcp.notion.com/mcp" },
  github: { name: "GitHub", endpoint: "https://api.githubcopilot.com/mcp/" },
  postgres: { name: "Postgres", endpoint: "" },
} satisfies Record<Connector, { name: string; endpoint: string }>;

type Server = RpcOutput["mcp"]["list"][number];

export function Integrations({ workspaceId }: { workspaceId: string }) {
  const { client } = useConsole();
  const { t } = useMessages();
  const cache = useQueryClient();
  const list = useQuery({ queryKey: ["mcp", workspaceId], queryFn: () => client.rpc.mcp.list({}) });
  const workspaces = useQuery(client.queries.workspaces());
  const [editing, setEditing] = useState<Server>();
  const [template, setTemplate] = useState<Connector>();
  const [skillSaved, setSkillSaved] = useState(false);
  const skill = useAction();
  async function refresh() {
    await cache.invalidateQueries({ queryKey: ["mcp"] });
  }

  return (
    <section className="grid max-w-3xl gap-5">
      <div>
        <Title>{t("mcp.title")}</Title>
        <p className="mt-1 text-sm text-muted-foreground">{t("mcp.description")}</p>
      </div>
      <section className="grid gap-3 rounded-panel border border-line p-4">
        <h2 className="font-semibold">{t("connectors.catalog")}</h2>
        <div className="flex flex-wrap gap-2">
          {(Object.keys(connectorTemplates) as Connector[]).map((key) => (
            <Button
              key={key}
              size="sm"
              aria-pressed={template === key}
              onClick={() => {
                setTemplate(key);
                setEditing(undefined);
              }}
            >
              {key === "postgres" ? t("connectors.readOnlyPostgres") : connectorTemplates[key].name}
            </Button>
          ))}
        </div>
        {template && (
          <p className="text-sm text-muted-foreground">
            {t(template === "postgres" ? "connectors.postgresHint" : "connectors.endpointHint")}
          </p>
        )}
        <div className="grid gap-1">
          <h3 className="font-medium">{t("connectors.triageSkill")}</h3>
          <p className="text-sm text-muted-foreground">{t("connectors.triageDescription")}</p>
          <Button
            className="w-fit"
            size="sm"
            disabled={skill.pending || skillSaved}
            onClick={() =>
              void skill.perform(async () => {
                await client.rpc.skills.create({
                  workspaceId,
                  name: t("connectors.triageSkill"),
                  instructions: t("connectors.triageBody"),
                });
                setSkillSaved(true);
                await cache.invalidateQueries({ queryKey: ["workspace", workspaceId] });
              })
            }
          >
            {t(skillSaved ? "connectors.skillAdded" : "connectors.addSkill")}
          </Button>
          <SettingsError error={skill.error} />
        </div>
      </section>
      <ServerForm
        key={editing?.id ?? template ?? "new"}
        template={template}
        workspaceId={workspaceId}
        server={editing}
        workspaces={workspaces.data ?? []}
        onSave={async () => {
          setEditing(undefined);
          setTemplate(undefined);
          await refresh();
        }}
        onCancel={() => setEditing(undefined)}
      />
      <GitHubForm workspaceId={workspaceId} refresh={refresh} />
      <SettingsListStatus
        pending={list.isPending}
        error={list.error}
        retry={() => void list.refetch()}
      />
      {list.data?.length ? (
        <ul className="grid gap-3">
          {list.data.map((server) => (
            <ServerRow
              key={server.id}
              server={server}
              edit={() => {
                setTemplate(undefined);
                setEditing(server);
              }}
              refresh={refresh}
            />
          ))}
        </ul>
      ) : (
        list.data && <p className="text-sm text-muted-foreground">{t("mcp.empty")}</p>
      )}
    </section>
  );
}

function ServerRow({
  server,
  edit,
  refresh,
}: {
  server: Server;
  edit: () => void;
  refresh: () => Promise<void>;
}) {
  const { client } = useConsole();
  const { t } = useMessages();
  const action = useAction();
  const [tools, setTools] = useState<RpcOutput["mcp"]["discover"]>();
  return (
    <li className="grid gap-2 rounded-panel border border-line p-4">
      <div>
        <h2 className="font-medium wrap-anywhere">{server.name}</h2>
        <p className="text-sm wrap-anywhere text-muted-foreground">{server.endpointUrl}</p>
      </div>
      <div className="flex flex-wrap gap-2">
        {!server.provider && (
          <Button variant="secondary" size="sm" onClick={edit}>
            {t("mcp.edit")}
          </Button>
        )}
        <Button
          variant="secondary"
          size="sm"
          disabled={action.pending}
          onClick={() =>
            void action.perform(async () => {
              setTools(undefined);
              setTools(await client.rpc.mcp.discover({ serverId: server.id }));
            })
          }
        >
          {t("mcp.discover")}
        </Button>
        <RemoveSetting
          label="mcp.remove"
          item={server.name}
          remove={() => client.rpc.mcp.remove({ serverId: server.id })}
          onRemoved={refresh}
        />
      </div>
      <SettingsError error={action.error} />
      {tools &&
        (tools.length ? (
          <ul className="grid gap-2 text-sm">
            {tools.map((tool) => (
              <li key={tool.name}>
                <span className="font-mono">{tool.name}</span>
                <p className="text-muted-foreground wrap-anywhere">{tool.description}</p>
              </li>
            ))}
          </ul>
        ) : (
          <p role="status" className="text-sm text-muted-foreground">
            {t("mcp.noTools")}
          </p>
        ))}
    </li>
  );
}

function ServerForm({
  server,
  template,
  workspaceId,
  workspaces,
  onSave,
  onCancel,
}: {
  server?: Server;
  template?: Connector;
  workspaceId: string;
  workspaces: readonly { id: string; name: string }[];
  onSave: () => Promise<void>;
  onCancel: () => void;
}) {
  const { client } = useConsole();
  const { t } = useMessages();
  const title = useId();
  const action = useAction();
  const preset = template && connectorTemplates[template];
  const [name, setName] = useState(server?.name ?? (preset ? preset.name : ""));
  const [endpointUrl, setEndpoint] = useState(
    server?.endpointUrl ?? (preset ? preset.endpoint : ""),
  );
  const [transport, setTransport] = useState<Server["transport"]>(
    server?.transport ?? "streamable_http",
  );
  const [availability, setAvailability] = useState<Server["availability"]>(
    server?.availability ?? (template ? "selected" : "all_workspaces"),
  );
  const [scope, setScope] = useState<string[]>(
    server?.workspaceIds ?? (template ? [workspaceId] : []),
  );
  const [authorization, setAuthorization] = useState("");
  const [clearHeaders, setClearHeaders] = useState(false);
  async function save(event: FormEvent) {
    event.preventDefault();
    const ok = await action.perform(async () => {
      await client.rpc.mcp.save({
        id: server?.id,
        name,
        endpointUrl,
        transport,
        availability,
        workspaceIds: availability === "selected" ? scope : [],
        headers: authorization.trim()
          ? { Authorization: authorization.trim() }
          : clearHeaders
            ? null
            : undefined,
      });
    });
    if (ok) {
      setName("");
      setEndpoint("");
      setAuthorization("");
      setClearHeaders(false);
      await onSave();
    }
  }
  return (
    <form
      aria-labelledby={title}
      onSubmit={(event) => void save(event)}
      className="grid gap-3 rounded-panel border border-line p-4"
    >
      <h2 id={title} className="font-semibold">
        {t(server ? "mcp.edit" : "mcp.add")}
      </h2>
      <SettingsField label="mcp.name">
        {(props) => (
          <input
            {...props}
            className={selectClass}
            value={name}
            onChange={(event) => setName(event.target.value)}
            required
            maxLength={180}
          />
        )}
      </SettingsField>
      <SettingsField label="mcp.url">
        {(props) => (
          <input
            {...props}
            className={selectClass}
            type="url"
            value={endpointUrl}
            onChange={(event) => setEndpoint(event.target.value)}
            required
            maxLength={2048}
          />
        )}
      </SettingsField>
      <details className="rounded-control border border-line px-3 py-2 text-sm">
        <summary className="cursor-pointer font-medium">{t("mcp.advanced")}</summary>
        <div className="mt-3 grid gap-3">
          <SettingsField label="mcp.transport">
            {(props) => (
              <select
                {...props}
                className={selectClass}
                value={transport}
                onChange={(event) =>
                  setTransport(event.target.value === "sse" ? "sse" : "streamable_http")
                }
              >
                <option value="streamable_http">Streamable HTTP</option>
                <option value="sse">SSE</option>
              </select>
            )}
          </SettingsField>
          <SettingsField label="mcp.credential">
            {(props) => (
              <input
                {...props}
                className={selectClass}
                type="password"
                autoComplete="off"
                value={authorization}
                onChange={(event) => setAuthorization(event.target.value)}
                maxLength={4096}
              />
            )}
          </SettingsField>
          {server?.hasHeaders && (
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={clearHeaders}
                onChange={(event) => setClearHeaders(event.target.checked)}
              />
              {t("mcp.clearCredential")}
            </label>
          )}
          {workspaces.length > 1 && (
            <SettingsField label="mcp.availability">
              {(props) => (
                <select
                  {...props}
                  className={selectClass}
                  value={availability}
                  onChange={(event) =>
                    setAvailability(
                      event.target.value === "selected" ? "selected" : "all_workspaces",
                    )
                  }
                >
                  <option value="all_workspaces">{t("mcp.allSpaces")}</option>
                  <option value="selected">{t("mcp.selectedSpaces")}</option>
                </select>
              )}
            </SettingsField>
          )}
          {workspaces.length > 1 && availability === "selected" && (
            <fieldset className="grid gap-2">
              <legend>{t("mcp.selectedSpaces")}</legend>
              {workspaces.map((workspace) => (
                <label key={workspace.id} className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={scope.includes(workspace.id)}
                    onChange={(event) =>
                      setScope(
                        event.target.checked
                          ? [...scope, workspace.id]
                          : scope.filter((id) => id !== workspace.id),
                      )
                    }
                  />
                  {workspace.name}
                </label>
              ))}
            </fieldset>
          )}
        </div>
      </details>
      <SettingsError error={action.error} />
      <div className="flex gap-2">
        <Button
          type="submit"
          variant="primary"
          disabled={action.pending || (availability === "selected" && !scope.length)}
        >
          {t("mcp.save")}
        </Button>
        {server && (
          <Button type="button" variant="ghost" disabled={action.pending} onClick={onCancel}>
            {t("approval.cancel")}
          </Button>
        )}
      </div>
    </form>
  );
}

function GitHubForm({
  workspaceId,
  refresh,
}: {
  workspaceId: string;
  refresh: () => Promise<void>;
}) {
  const { client } = useConsole();
  const { t } = useMessages();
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
    <details className="rounded-panel border border-line p-4">
      <summary id={id} className="cursor-pointer font-semibold">
        {t("mcp.connectGithub")}
      </summary>
      <form
        aria-labelledby={id}
        onSubmit={(event) => void connect(event)}
        className="mt-3 grid gap-3"
      >
        <SettingsField label="mcp.accountLabel">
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
        <SettingsField label="mcp.githubToken">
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
          {t("mcp.connectGithub")}
        </Button>
      </form>
    </details>
  );
}
