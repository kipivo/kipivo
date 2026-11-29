import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { Button } from "@kipivo/ui";
import { useEffect, useState } from "react";

export function DesktopUpdate() {
  const locale = useLocale();
  const [version, setVersion] = useState<string>();
  const [installing, setInstalling] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    void import("@tauri-apps/api/core")
      .then(({ invoke, isTauri }) =>
        isTauri() ? invoke<string | null>("desktop_available_update") : null,
      )
      .then((available) => {
        if (active && available) setVersion(available);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);
  if (!version) return null;
  return (
    <div className="flex flex-wrap items-center justify-center gap-3 border-b border-line bg-accent-soft px-4 py-2 text-sm">
      <p role="status">
        {failed
          ? m.desktopUpdateFailed({}, { locale })
          : m.desktopUpdateAvailable({ version }, { locale })}
      </p>
      <Button
        type="button"
        variant="secondary"
        size="sm"
        disabled={installing}
        onClick={async () => {
          setFailed(false);
          setInstalling(true);
          try {
            const { invoke } = await import("@tauri-apps/api/core");
            await invoke("desktop_install_update", { expectedVersion: version });
          } catch {
            setFailed(true);
            setInstalling(false);
          }
        }}
      >
        {m.desktopUpdateInstall({}, { locale })}
      </Button>
    </div>
  );
}
