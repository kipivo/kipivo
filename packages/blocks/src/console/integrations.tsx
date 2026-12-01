import type { RpcOutput } from "@kipivo/protocol";
import { Button } from "@kipivo/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { RemoveSetting, SettingsError, SettingsListStatus } from "../bots/bot-settings/shared";
import { useAction, useMessages } from "../shared";
import { useConsole } from "./context";
import { GitHubForm } from "./github-connector-form";
import { connectorTemplates, ServerForm, type Connector, type McpServer } from "./mcp-server-form";
import { Title } from "./presentation";

export function Integrations({ workspaceId }: { workspaceId: string }) {
  const { client } = useConsole();
  const { t } = useMessages();
  const cache = useQueryClient();
  const list = useQuery({ queryKey: ["mcp", workspaceId], queryFn: () => client.rpc.mcp.list({}) });
  const workspaces = useQuery(client.queries.workspaces());
  const [editing, setEditing] = useState<McpServer>();
  const [template, setTemplate] = useState<Connector>();
  const [skillSaved, setSkillSaved] = useState(false);
  const skill = useAction();

  async function refresh() {
    await cache.invalidateQueries({ queryKey: ["mcp"] });
  }

  return (
    <section className="grid max-w-5xl gap-6">
      <div>
        <Title>{t("mcp.title")}</Title>
        <p className="mt-1 text-sm text-muted-foreground">{t("mcp.description")}</p>
      </div>
      <section className="grid gap-3 rounded-panel border border-border bg-card p-4 sm:p-5">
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
  server: McpServer;
  edit: () => void;
  refresh: () => Promise<void>;
}) {
  const { client } = useConsole();
  const { t } = useMessages();
  const action = useAction();
  const [tools, setTools] = useState<RpcOutput["mcp"]["discover"]>();

  return (
    <li className="grid gap-2 rounded-panel border border-border bg-card p-4 sm:p-5">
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
