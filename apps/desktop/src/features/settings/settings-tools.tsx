import { Ban, FolderPen, RefreshCw, ShieldAlert, Terminal } from "lucide-react";
import { useEffect, useId, useState } from "react";
import type { Workspace } from "../../app/controller.js";
import type { LocalTool } from "../../bindings.gen.js";
import { DefaultSourceButton, InfoTip, SettingsGroup, SettingsRow } from "./settings-group.js";

function toolStatus({ installed, enabled, needsConfirmation }: LocalTool, active: boolean) {
  if (needsConfirmation) return installed ? "toolChanged" : "toolUnavailable";
  if (!installed) return "cliMissing";
  if (!enabled) return "toolDetected";
  return active ? "active" : "toolEnabled";
}

function ToolRow({ app, tool, scanning }: { app: Workspace; tool: LocalTool; scanning: boolean }) {
  const { t, state, busy } = app;
  const { source, name, installed, enabled } = tool;
  const active = enabled && state.active.source === source;
  const statusId = useId();
  const locked = busy || scanning;

  function toggle() {
    if (!enabled) return app.tools("enable-" + tool.id);
    return source === "acp" ? app.external(true) : app.tools("remove-" + source);
  }

  return (
    <div className="settings-row local-tool" data-test={tool.id + "-tool"}>
      <div className="settings-row-meta">
        <div className="tool-head-line">
          <strong>{name}</strong>
          {tool.protocol === "acp" ? (
            <span className="cap-pill warn-pill">
              <ShieldAlert />
              {t.capSystemPerm}
            </span>
          ) : (
            <>
              <span className="cap-pill">
                <FolderPen />
                {tool.shell ? t.capWorkspaceWrite : t.capProjectTools}
              </span>
              {!tool.shell ? (
                <span className="cap-pill muted-pill">
                  <Ban />
                  {t.capShellOff}
                </span>
              ) : (
                <span className="cap-pill">
                  <Terminal />
                  {t.capShellOn}
                </span>
              )}
            </>
          )}
        </div>
        <small id={statusId} data-installed={installed}>
          {t[toolStatus(tool, active)]}
        </small>
      </div>
      <div className="settings-row-control">
        {installed && enabled && <DefaultSourceButton app={app} sourceId={source} />}
        {installed && enabled && !active && (
          <button
            type="button"
            className="secondary"
            data-test={"use-" + source}
            disabled={locked}
            onClick={async () => {
              if (await app.chat("model", 0, source)) app.openPanel();
            }}
          >
            {t.useCLI}
          </button>
        )}
        {tool.needsConfirmation ? (
          <>
            {installed && (
              <button
                type="button"
                className="secondary"
                disabled={locked}
                data-test={"reconnect-" + source}
                onClick={() => void toggle()}
              >
                {t.toolReconnect}
              </button>
            )}
            <button
              type="button"
              className="secondary"
              disabled={locked}
              onClick={() =>
                void (source === "acp" ? app.external(true) : app.tools("remove-" + source))
              }
            >
              {t.toolForget}
            </button>
          </>
        ) : (
          <button
            type="button"
            className="toggle"
            role="switch"
            aria-checked={enabled}
            aria-label={name}
            aria-describedby={statusId}
            disabled={locked || (!installed && !enabled)}
            onClick={() => void toggle()}
          >
            <span />
          </button>
        )}
      </div>
    </div>
  );
}

function CustomTools({ app }: { app: Workspace }) {
  const { t, state, busy } = app;
  return (
    <details className="custom-tools">
      <summary>{t.customTools}</summary>
      <div className="settings-card">
        {(["codex", "pi", "acp"] as const).map((id) => {
          const selected = id === "acp" ? state.external : state[id];
          return (
            <SettingsRow
              key={id}
              label={id === "acp" ? "ACP" : id === "pi" ? "Pi CLI" : "Codex CLI"}
              description={selected || undefined}
            >
              <button
                className="secondary"
                type="button"
                disabled={busy}
                data-test={"pick-" + id}
                onClick={() => void (id === "acp" ? app.external(false) : app.tools(id))}
              >
                {selected ? t.replaceAgent : t.chooseAgent}
              </button>
            </SettingsRow>
          );
        })}
      </div>
    </details>
  );
}

export function LocalTools({ app }: { app: Workspace }) {
  const { t, busy, localTools } = app;
  const [tools, setTools] = useState<LocalTool[]>();
  const [scanning, setScanning] = useState(true);
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setScanning(true);
    // Avoid probing the filesystem for a discarded mount.
    queueMicrotask(async () => {
      if (cancelled) return;
      const result = await localTools();
      if (cancelled) return;
      setTools(result || undefined);
      setScanning(false);
    });
    return () => {
      cancelled = true;
    };
  }, [localTools, refresh]);

  useEffect(() => {
    const rescan = () => {
      if (!busy && !scanning) setRefresh((n) => n + 1);
    };
    window.addEventListener("focus", rescan);
    return () => window.removeEventListener("focus", rescan);
  }, [busy, scanning]);

  const cli = tools?.filter((tool) => tool.protocol !== "acp");
  const adapters = tools?.filter((tool) => tool.protocol === "acp");
  function row(tool: LocalTool) {
    return <ToolRow key={tool.id} app={app} tool={tool} scanning={scanning} />;
  }
  return (
    <div className="settings-sections" aria-busy={scanning}>
      <SettingsGroup
        setting="tools"
        title={
          <span className="group-title-with-tip">
            {t.installedCLI}
            <InfoTip text={t.cliDetails} />
          </span>
        }
        action={
          <button
            type="button"
            className="icon"
            data-test="refresh-tools"
            title={t.discover}
            aria-label={t.discover}
            disabled={busy || scanning}
            onClick={() => setRefresh((n) => n + 1)}
          >
            <RefreshCw />
          </button>
        }
      >
        {cli ? (
          cli.map(row)
        ) : (
          <div className="settings-block">
            <small role="status">{scanning ? t.toolScanning : t.toolScanFailed}</small>
          </div>
        )}
      </SettingsGroup>
      {adapters && (
        <SettingsGroup
          setting="acp"
          title={
            <span className="group-title-with-tip">
              {t.external} · ACP
              <InfoTip text={t.externalDetails + " " + t.externalWarning} />
            </span>
          }
        >
          {adapters.length ? (
            adapters.map(row)
          ) : (
            <div className="settings-block">
              <small>{t.noAgent}</small>
            </div>
          )}
        </SettingsGroup>
      )}
      <CustomTools app={app} />
    </div>
  );
}
