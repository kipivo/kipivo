import { useStore } from "zustand";
import type { StreamStore } from "../../stores/stream-store";
import { useEffect, useState } from "react";
import type { KipivoClient } from "@kipivo/client";
import { PtyTerminalPane } from "@kipivo/features/cockpit/web";
import { Alert, Button, Select } from "@kipivo/ui/web";
import { useTranslations } from "@kipivo/i18n/desktop";
import type { Project } from "@kipivo/protocol/domain";

export async function openTerminal(client: KipivoClient, project: Project) {
  const result = await client.sendCommand({
    workspaceId: project.workspaceId,
    body: { type: "pty.open", projectId: project.id, owner: "human", cols: 100, rows: 30 },
  });
  if (!result.ok) throw Error(result.code);
  return String(result.data.ptyId);
}
type Props = {
  client: KipivoClient;
  project: Project;
  preferred?: string;
  stream: StreamStore;
};
export function WorkspaceTerminal({ client, project, preferred, stream }: Props) {
  const t = useTranslations();
  const [selected, select] = useState(preferred);
  const [sessions, setSessions] = useState<string[]>([]);
  const [refresh, reload] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, failed] = useState(false);
  const { workspaceId, id: projectId } = project;
  const current = selected && sessions.includes(selected) ? selected : sessions[0];
  const screenText = useStore(stream, (state) =>
    current ? state.ptyScreensById[current] : undefined,
  );
  const snapshot = stream.getState().setPtySnapshot;
  useEffect(() => {
    let disposed = false;
    void client.rpc.pty
      .list({ workspaceId, projectId })
      .then((ids) => {
        if (!disposed) {
          setSessions(ids);
          failed(false);
        }
      })
      .catch(() => {
        if (!disposed) failed(true);
      });
    return () => {
      disposed = true;
    };
  }, [client, workspaceId, projectId, refresh]);
  useEffect(() => {
    if (!current) return;
    let disposed = false;
    void (async () => {
      const res = await client.sendCommand({
        workspaceId,
        body: { type: "pty.snapshot", ptyId: current },
      });
      if (!res.ok) throw Error(res.code);
      const screen = await client.rpc.pty.snapshot({ ptyId: current });
      if (!disposed && screen) snapshot(current, screen.screenText);
    })().catch(() => {
      if (!disposed) failed(true);
    });
    return () => {
      disposed = true;
    };
  }, [client, workspaceId, current, refresh, snapshot]);
  async function perform(action: () => Promise<void>) {
    if (busy) return;
    failed(false);
    setBusy(true);
    try {
      await action();
    } catch {
      failed(true);
    } finally {
      setBusy(false);
    }
  }
  const launch = () =>
    perform(async () => {
      const id = await openTerminal(client, project);
      select(id);
      reload((n) => n + 1);
    });
  return (
    <div className="flex h-full min-h-0 flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2 rounded-control border border-border bg-muted/30 px-2.5 py-1.5 text-xs">
        <span className="truncate font-medium text-foreground">{project.name}</span>
        {sessions.length > 1 && (
          <Select
            size="sm"
            className="w-32"
            aria-label={t("cockpit.terminal")}
            value={current ?? null}
            onChange={select}
            options={sessions.map((id) => ({ value: id, label: id.slice(-8) }))}
          />
        )}
        <div className="ml-auto flex items-center gap-1.5">
          <Button size="sm" variant="secondary" disabled={busy} onClick={() => void launch()}>
            {t("cockpit.newTerminal")}
          </Button>
          {current && (
            <Button
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() =>
                void perform(async () => {
                  const res = await client.sendCommand({
                    workspaceId,
                    body: { type: "pty.close", ptyId: current },
                  });
                  if (!res.ok) throw Error(res.code);
                  reload((n) => n + 1);
                })
              }
            >
              {t("cockpit.endTerminal")}
            </Button>
          )}
        </div>
      </div>
      {error && (
        <Alert tone="error" className="text-xs">
          {t("cockpit.terminalError")}
        </Alert>
      )}
      {current && (
        <div className="min-h-0 flex-1">
          <PtyTerminalPane
            key={current}
            ptyId={current}
            screenText={screenText ?? ""}
            owner="human"
            onSendCommand={(cmd) =>
              void perform(async () => {
                const bytes = new TextEncoder().encode(cmd);
                const dataBase64 = btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(""));
                const res = await client.sendCommand({
                  workspaceId,
                  body: { type: "pty.write", ptyId: current, dataBase64 },
                });
                if (!res.ok) throw Error(res.code);
              })
            }
            onSendSignal={(signal) =>
              void perform(async () => {
                const res = await client.sendCommand({
                  workspaceId,
                  body: { type: "pty.signal", ptyId: current, signal },
                });
                if (!res.ok) throw Error(res.code);
              })
            }
            onRefreshSnapshot={() => reload((n) => n + 1)}
          />
        </div>
      )}
    </div>
  );
}
