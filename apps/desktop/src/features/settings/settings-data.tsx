import { Check, Copy, Download, Lock, RotateCcw, Trash2, Upload } from "lucide-react";
import { useEffect, useRef, useState, type ChangeEvent } from "react";
import type { Workspace } from "../../app/controller.js";
import { Desktop, type DataSummary } from "../../bindings.gen.js";
import { SettingsGroup, SettingsRow } from "./settings-group.js";

const HISTORY_SCALE_BYTES = 16 * 1024 * 1024;

function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function DataPrivacy({ app }: { app: Workspace }) {
  const { t, state, busy } = app;
  const [summary, setSummary] = useState<DataSummary>();
  const [copiedPath, setCopiedPath] = useState(false);
  const [importDone, setImportDone] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let active = true;
    void Desktop.dataSummary(state.revision).then(
      (next) => {
        if (active) setSummary(next);
      },
      () => undefined,
    );
    return () => {
      active = false;
    };
  }, [state.revision]);

  async function copyPath(value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedPath(true);
      setTimeout(() => setCopiedPath(false), 1500);
    } catch {
      /* Clipboard may be unavailable in restricted contexts. */
    }
  }

  function downloadExport() {
    if (!summary?.settingsExport) return;
    const blob = new Blob([summary.settingsExport + "\n"], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "kipivo-preferences.json";
    link.click();
    URL.revokeObjectURL(url);
  }

  async function handleFileImport(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    const raw = await file.text();
    if (!raw.trim()) return;
    setImportDone(false);
    const ok = await app.importSettings(raw);
    if (ok) setImportDone(true);
  }

  const historyRatio = summary?.historyBytes
    ? Math.min(100, Math.max(6, Math.round((summary.historyBytes / HISTORY_SCALE_BYTES) * 100)))
    : 0;
  const tasksRatio =
    summary && summary.tasksTotal > 0
      ? Math.round((summary.tasksCompleted / summary.tasksTotal) * 100)
      : 0;

  return (
    <div className="settings-sections">
      <SettingsGroup title={t.storageSummary}>
        {/* Visual segmented storage & task completion meter */}
        <div className="settings-block">
          <div className="storage-meter-grid">
            <div className="meter-col">
              <div className="meter-head">
                <span>
                  <i className="legend-dot history-dot" />
                  {t.historyUsage}
                </span>
                {summary ? (
                  <strong className="tabular">
                    {state.history ? formatBytes(summary.historyBytes) : t.disabled}
                  </strong>
                ) : (
                  <span className="skeleton" style={{ width: 52, height: 12 }} />
                )}
              </div>
              <div className="meter-track" aria-hidden="true">
                {state.history && historyRatio > 0 && (
                  <div className="meter-fill history-fill" style={{ width: `${historyRatio}%` }} />
                )}
              </div>
            </div>

            <div className="meter-col">
              <div className="meter-head">
                <span>
                  <i className="legend-dot tasks-dot" />
                  {t.tasksUsage}
                </span>
                {summary ? (
                  <strong className="tabular">
                    {summary.tasksCompleted} / {summary.tasksTotal}
                  </strong>
                ) : (
                  <span className="skeleton" style={{ width: 44, height: 12 }} />
                )}
              </div>
              <div className="meter-track" aria-hidden="true">
                {tasksRatio > 0 && (
                  <div className="meter-fill tasks-fill" style={{ width: `${tasksRatio}%` }} />
                )}
              </div>
            </div>
          </div>
        </div>

        <SettingsRow setting="history" label={t.history} description={t.historyDetails}>
          {state.history &&
            state.account.status !== "offline" &&
            (summary?.historyBytes ?? 0) > 0 && (
              <button
                type="button"
                className="secondary danger-text"
                disabled={busy}
                onClick={() => void app.history(false)}
              >
                <Trash2 />
                {t.clearHistory}
              </button>
            )}
          <button
            type="button"
            className="toggle"
            role="switch"
            aria-label={t.history}
            aria-checked={state.history}
            disabled={busy || state.account.status === "offline"}
            onClick={() => void app.history(!state.history)}
          >
            <span />
          </button>
        </SettingsRow>

        {summary && summary.tasksCompleted > 0 && state.account.status !== "offline" && (
          <SettingsRow label={t.tasksUsage}>
            <button
              type="button"
              className="secondary danger-text"
              disabled={busy}
              onClick={() => void app.clearCompletedTasks()}
            >
              <Trash2 />
              {t.clearCompletedTasks}
            </button>
          </SettingsRow>
        )}

        <SettingsRow
          label={t.profileFolder}
          description={
            summary ? (
              <span className="mono-value">{summary.profileDir || "—"}</span>
            ) : (
              <span className="skeleton" style={{ width: 180, height: 12 }} />
            )
          }
        >
          {summary?.profileDir && (
            <button
              type="button"
              className="secondary"
              onClick={() => void copyPath(summary.profileDir)}
            >
              {copiedPath ? <Check /> : <Copy />}
              {copiedPath ? t.copied : t.copy}
            </button>
          )}
        </SettingsRow>
      </SettingsGroup>

      <SettingsGroup setting="backup" title={t.sectionBackup}>
        <SettingsRow
          label={t.exportSettings}
          description={
            <span className="cap-row">
              <span className="cap-pill">
                <Check />
                {t.scopePrefs}
              </span>
              <span className="cap-pill">
                <Check />
                {t.scopePrompts}
              </span>
              <span className="cap-pill">
                <Lock />
                {t.scopeNoSecrets}
              </span>
            </span>
          }
        >
          <input
            ref={fileInputRef}
            type="file"
            accept=".json,application/json"
            hidden
            onChange={(e) => void handleFileImport(e)}
          />
          <button
            type="button"
            className="secondary"
            disabled={!summary?.settingsExport}
            onClick={downloadExport}
          >
            <Download />
            {t.exportSettings}
          </button>
          <button
            type="button"
            className="secondary"
            disabled={busy}
            onClick={() => fileInputRef.current?.click()}
          >
            <Upload />
            {t.importSettings}
          </button>
          <button
            type="button"
            className="secondary"
            disabled={busy}
            onClick={() => void app.resetSettings()}
          >
            <RotateCcw />
            {t.resetSettings}
          </button>
        </SettingsRow>

        {importDone && (
          <div className="settings-block">
            <p role="status" className="footnote">
              {t.importSuccess}
            </p>
          </div>
        )}
      </SettingsGroup>

      <SettingsGroup setting="localSetup" title={t.localSetup}>
        <SettingsRow label={t.models} description={t.modelSharingHint}>
          <span className="cap-pill tabular">
            {t.savedConnectionCount(summary?.providersCount ?? state.profiles.length)}
          </span>
        </SettingsRow>
        <SettingsRow label={t.diff} description={t.diffHint}>
          <span className="cap-pill">{state.diff ? t.enabled : t.disabled}</span>
        </SettingsRow>
      </SettingsGroup>
    </div>
  );
}
