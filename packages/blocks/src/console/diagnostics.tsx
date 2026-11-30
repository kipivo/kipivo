import { diagnosticFrames, type DiagnosticEvent, type DiagnosticFrame } from "@kipivo/protocol";
import type { KipivoClient } from "@kipivo/client/react";
import { useEffect, useState } from "react";
import { useHost } from "../host";
import { useMessages } from "../shared";

const preference = "kipivo:detailed-diagnostics";
const changed = "kipivo:diagnostics-changed";

export function DiagnosticsSetting() {
  const { t } = useMessages();
  const [enabled, setEnabled] = useState(false);
  useEffect(() => {
    setEnabled(localStorage.getItem(preference) === "1");
  }, []);
  return (
    <label className="flex items-center gap-2 text-sm">
      <input
        type="checkbox"
        checked={enabled}
        onChange={(event) => {
          setEnabled(event.target.checked);
          localStorage.setItem(preference, event.target.checked ? "1" : "0");
          window.dispatchEvent(new Event(changed));
        }}
      />
      {t("usage.diagnostics")}
    </label>
  );
}

export function DiagnosticsController({ client }: { client: KipivoClient }) {
  const { nativeDiagnostics, diagnosticVersion } = useHost();
  useEffect(() => {
    let active = true;
    let permitted = false;
    let lastSent = 0;
    const send = (kind: DiagnosticEvent["kind"], frames: DiagnosticFrame[]) => {
      if (!permitted || !active || localStorage.getItem(preference) !== "1") return;
      if (Date.now() - lastSent < 30_000) return;
      lastSent = Date.now();
      void Promise.resolve(diagnosticVersion?.() ?? "0.0.0")
        .then((version) => {
          if (!active || localStorage.getItem(preference) !== "1") return;
          return client.diagnostics.send({
            platform: kind === "panic" ? "tauri" : nativeDiagnostics ? "desktop" : "web",
            version,
            kind,
            frames,
          });
        })
        .catch(() => {});
    };
    const failure = (event: ErrorEvent) => send("error", diagnosticFrames(event.error));
    const rejection = (event: PromiseRejectionEvent) =>
      send("rejection", diagnosticFrames(event.reason));
    function refresh() {
      const consent = localStorage.getItem(preference) === "1";
      permitted = false;
      if (!consent) {
        void nativeDiagnostics?.(false).catch(() => {});
        return;
      }
      void client.diagnostics
        .enabled()
        .then(async (available) => {
          if (!active || localStorage.getItem(preference) !== "1") return;
          permitted = available;
          const crash = await nativeDiagnostics?.(available);
          if (crash) send("panic", [crash]);
        })
        .catch(() => {});
    }
    refresh();
    window.addEventListener(changed, refresh);
    window.addEventListener("error", failure);
    window.addEventListener("unhandledrejection", rejection);
    return () => {
      active = false;
      window.removeEventListener(changed, refresh);
      window.removeEventListener("error", failure);
      window.removeEventListener("unhandledrejection", rejection);
    };
  }, [client, nativeDiagnostics, diagnosticVersion]);
  return null;
}
