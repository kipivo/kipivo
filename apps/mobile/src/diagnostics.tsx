import { diagnosticFrames } from "@kipivo/protocol";
import Constants from "expo-constants";
import * as SecureStore from "expo-secure-store";
import { useEffect, useState } from "react";
import { Switch } from "react-native";
import { useSession } from "./session";
import { GroupedRow, useCopy } from "./ui";

const key = "kipivo.diagnostics";
let consent = false;
const errorUtils = (
  globalThis as typeof globalThis & {
    ErrorUtils?: {
      getGlobalHandler(): (error: unknown, fatal?: boolean) => void;
      setGlobalHandler(handler: (error: unknown, fatal?: boolean) => void): void;
    };
  }
).ErrorUtils;

export function MobileDiagnostics() {
  const { client } = useSession();
  useEffect(() => {
    let active = true;
    let last = 0;
    let capability = false;
    void SecureStore.getItemAsync(key)
      .then(async (value) => {
        if (!active) return;
        consent = value === "1";
        capability = await client.diagnostics.enabled();
      })
      .catch(() => {});
    const previous = errorUtils?.getGlobalHandler();
    if (!previous) return;
    errorUtils?.setGlobalHandler((error, fatal) => {
      if (consent && capability && active && Date.now() - last >= 30_000) {
        last = Date.now();
        void client.diagnostics
          .send({
            platform: "mobile",
            kind: "error",
            version: Constants.expoConfig?.version ?? "0.0.0",
            frames: diagnosticFrames(error),
          })
          .catch(() => {});
      }
      previous(error, fatal);
    });
    return () => {
      active = false;
      errorUtils?.setGlobalHandler(previous);
    };
  }, [client]);
  return null;
}

export function MobileDiagnosticsSetting() {
  const t = useCopy();
  const [enabled, setEnabled] = useState(false);
  useEffect(() => {
    void SecureStore.getItemAsync(key)
      .then((value) => setEnabled(value === "1"))
      .catch(() => {});
  }, []);
  return (
    <GroupedRow
      title={t("usage.diagnostics")}
      accessory={
        <Switch
          accessibilityLabel={t("usage.diagnostics")}
          value={enabled}
          onValueChange={(value) => {
            consent = value;
            setEnabled(value);
            void SecureStore.setItemAsync(key, value ? "1" : "0").catch(() => {
              consent = false;
              setEnabled(false);
            });
          }}
        />
      }
    />
  );
}
