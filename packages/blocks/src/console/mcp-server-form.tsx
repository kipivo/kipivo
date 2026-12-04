import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import type { RpcOutput } from "@kipivo/protocol";
import { Button, Checkbox, Disclosure, Select } from "@kipivo/ui";
import { useId, useState, type FormEvent } from "react";
import { selectClass, SettingsError, SettingsField } from "../settings-primitives";
import { useAction } from "@kipivo/diff/shared";
import { useConsole } from "./context";

export type Connector = "sentry" | "linear" | "notion" | "github" | "postgres";

export const connectorTemplates = {
  sentry: { name: "Sentry", endpoint: "https://mcp.sentry.dev/mcp" },
  linear: { name: "Linear", endpoint: "https://mcp.linear.app/mcp" },
  notion: { name: "Notion", endpoint: "https://mcp.notion.com/mcp" },
  github: { name: "GitHub", endpoint: "https://api.githubcopilot.com/mcp/" },
  postgres: { name: "Postgres", endpoint: "" },
} satisfies Record<Connector, { name: string; endpoint: string }>;

export type McpServer = RpcOutput["mcp"]["list"][number];

export function ServerForm({
  server,
  template,
  workspaceId,
  workspaces,
  onSave,
  onCancel,
}: {
  server?: McpServer;
  template?: Connector;
  workspaceId: string;
  workspaces: readonly { id: string; name: string }[];
  onSave: () => Promise<void>;
  onCancel: () => void;
}) {
  const { client } = useConsole();
  const { t } = useLocale();
  const title = useId();
  const action = useAction();
  const preset = template && connectorTemplates[template];
  const [name, setName] = useState(server?.name ?? (preset ? preset.name : ""));
  const [endpointUrl, setEndpoint] = useState(
    server?.endpointUrl ?? (preset ? preset.endpoint : ""),
  );
  const [transport, setTransport] = useState<McpServer["transport"]>(
    server?.transport ?? "streamable_http",
  );
  const [availability, setAvailability] = useState<McpServer["availability"]>(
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
      className="grid gap-3 rounded-panel border border-border p-4"
    >
      <h2 id={title} className="font-semibold">
        {t(server ? m.mcpEdit : m.mcpAdd)}
      </h2>
      <SettingsField label={t(m.mcpName)}>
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
      <SettingsField label={t(m.mcpUrl)}>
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
      <Disclosure
        className="rounded-control border border-border px-3 py-2 text-sm"
        summaryClassName="font-medium"
        summary={t(m.mcpAdvanced)}
      >
        <div className="mt-3 grid gap-3">
          <SettingsField label={t(m.mcpTransport)}>
            {(props) => (
              <Select
                {...props}
                value={transport}
                items={[
                  { value: "streamable_http", label: "Streamable HTTP" },
                  { value: "sse", label: "SSE" },
                ]}
                onValueChange={setTransport}
              />
            )}
          </SettingsField>
          <SettingsField label={t(m.mcpCredential)}>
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
            <label className="flex cursor-pointer items-center gap-2">
              <Checkbox checked={clearHeaders} onCheckedChange={setClearHeaders} />
              {t(m.mcpClearCredential)}
            </label>
          )}
          {workspaces.length > 1 && (
            <SettingsField label={t(m.mcpAvailability)}>
              {(props) => (
                <Select
                  {...props}
                  value={availability}
                  items={[
                    { value: "all_workspaces", label: t(m.mcpAllSpaces) },
                    { value: "selected", label: t(m.mcpSelectedSpaces) },
                  ]}
                  onValueChange={setAvailability}
                />
              )}
            </SettingsField>
          )}
          {workspaces.length > 1 && availability === "selected" && (
            <fieldset className="grid gap-2">
              <legend>{t(m.mcpSelectedSpaces)}</legend>
              {workspaces.map((workspace) => (
                <label key={workspace.id} className="flex cursor-pointer items-center gap-2">
                  <Checkbox
                    checked={scope.includes(workspace.id)}
                    onCheckedChange={(checked) =>
                      setScope(
                        checked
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
      </Disclosure>
      <SettingsError error={action.error} />
      <div className="flex gap-2">
        <Button
          type="submit"
          variant="primary"
          disabled={action.pending || (availability === "selected" && !scope.length)}
        >
          {t(m.mcpSave)}
        </Button>
        {server && (
          <Button type="button" variant="ghost" disabled={action.pending} onClick={onCancel}>
            {t(m.approvalCancel)}
          </Button>
        )}
      </div>
    </form>
  );
}
