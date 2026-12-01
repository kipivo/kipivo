import { diagnosticFrames, type DiagnosticEvent, type DiagnosticFrame } from "@kipivo/protocol";
import type { KipivoClient } from "@kipivo/client/react";
import { useEffect } from "react";
import { useHost } from "../host";
import { useMessages } from "../shared";
import { useConsolePrefs, useHydrateConsolePrefs } from "../store/console-prefs";

export function DiagnosticsSetting() {
  useHydrateConsolePrefs();
  const { t } = useMessages();
  const enabled = useConsolePrefs((state) => state.diagnosticsEnabled);
  const setEnabled = useConsolePrefs((state) => state.setDiagnosticsEnabled);
  return (
    <label className="flex items-center gap-2 text-sm">
      <input
        type="checkbox"
        checked={enabled}
        onChange={(event) => setEnabled(event.target.checked)}
      />
      {t("usage.diagnostics")}
    </label>
  );
}

export function DiagnosticsController({ client }: { client: KipivoClient }) {
  useHydrateConsolePrefs();
  const { nativeDiagnostics, diagnosticVersion } = useHost();
  const consent = useConsolePrefs((state) => state.diagnosticsEnabled);

  useEffect(() => {
    let active = true;
    let permitted = false;
    let lastSent = 0;

    const send = (kind: DiagnosticEvent["kind"], frames: DiagnosticFrame[]) => {
      if (!permitted || !active || !useConsolePrefs.getState().diagnosticsEnabled) return;
      if (Date.now() - lastSent < 30_000) return;
      lastSent = Date.now();
      void Promise.resolve(diagnosticVersion?.() ?? "0.0.0")
        .then((version) => {
          if (!active || !useConsolePrefs.getState().diagnosticsEnabled) return;
          return client.diagnostics.send({
            platform: kind === "panic" ? "tauri" : nativeDiagnostics ? "desktop" : "web",
            version,
            kind,
            frames,
          });
        })
        .catch(() => {});
    };

    if (!consent) {
      void nativeDiagnostics?.(false).catch(() => {});
      return () => {
        active = false;
      };
    }

    const failure = (event: ErrorEvent) => send("error", diagnosticFrames(event.error));
    const rejection = (event: PromiseRejectionEvent) =>
      send("rejection", diagnosticFrames(event.reason));

    void client.diagnostics
      .enabled()
      .then(async (available) => {
        if (!active || !useConsolePrefs.getState().diagnosticsEnabled) return;
        permitted = available;
        const crash = await nativeDiagnostics?.(available);
        if (crash) send("panic", [crash]);
      })
      .catch(() => {});

    window.addEventListener("error", failure);
    window.addEventListener("unhandledrejection", rejection);
    return () => {
      active = false;
      window.removeEventListener("error", failure);
      window.removeEventListener("unhandledrejection", rejection);
    };
  }, [client, consent, nativeDiagnostics, diagnosticVersion]);

  return null;
}
