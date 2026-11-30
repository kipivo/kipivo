import type { RpcOutput } from "@kipivo/protocol";
import { Button, Input, Notice } from "@kipivo/ui";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { useMessages } from "../shared";
import { useConsole } from "./context";
import { credentialPresets } from "./credential-presets";
import { control, SettingsField } from "./settings-field";

type Credential = RpcOutput["settings"]["listCredentials"][number];

export function ModelCredentials({
  credentials,
  refresh,
}: {
  credentials: Credential[];
  refresh: () => Promise<void>;
}) {
  const { client } = useConsole();
  const { t } = useMessages();
  const [selection, setSelection] = useState<keyof typeof credentialPresets>("openai");
  const preset = credentialPresets[selection];
  const add = useMutation({
    mutationFn: (form: FormData) =>
      client.rpc.settings.addCredential({
        provider: preset.provider,
        apiKey: String(form.get("key")),
        label: String(form.get("label")),
        baseUrl: String(form.get("url") ?? "").trim() || null,
        inputCentsPerMillion: Number(form.get("input")),
        outputCentsPerMillion: Number(form.get("output")),
      }),
    onSuccess: refresh,
  });
  return (
    <section className="grid gap-4 rounded-panel border p-4">
      <h2 className="font-semibold">{t("settings.credentials")}</h2>
      {credentials.length > 0 && (
        <ul className="divide-y">
          {credentials.map((item) => (
            <CredentialRow key={item.id} item={item} refresh={refresh} />
          ))}
        </ul>
      )}
      <details>
        <summary className="cursor-pointer text-sm font-medium">{t("settings.add")}</summary>
        <form
          className="mt-3 grid gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            const form = event.currentTarget;
            add.mutate(new FormData(form), {
              onSuccess: () => {
                form.reset();
                setSelection("openai");
              },
            });
          }}
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <SettingsField label={t("settings.provider")}>
              {(id) => (
                <select
                  className={control}
                  id={id}
                  value={selection}
                  onChange={(event) => {
                    const next = event.target.value;
                    if (Object.hasOwn(credentialPresets, next))
                      setSelection(next as typeof selection);
                  }}
                >
                  {Object.entries(credentialPresets).map(([key, item]) => (
                    <option key={key} value={key}>
                      {key === "compatible"
                        ? t("settings.compatible")
                        : key === "ollama"
                          ? t("settings.ollamaGateway")
                          : item.label}
                    </option>
                  ))}
                </select>
              )}
            </SettingsField>
            <SettingsField label={t("settings.label")}>
              {(id) => (
                <Input key={selection} id={id} name="label" defaultValue={preset.label} required />
              )}
            </SettingsField>
            {preset.provider !== "openai" && (
              <SettingsField label={t("settings.baseUrl")}>
                {(id) => (
                  <Input
                    key={selection}
                    type="url"
                    id={id}
                    name="url"
                    defaultValue={preset.url}
                    placeholder="https://"
                    required
                  />
                )}
              </SettingsField>
            )}
            <SettingsField label={t("settings.apiKey")}>
              {(id) => (
                <Input
                  type="password"
                  autoComplete="off"
                  id={id}
                  name="key"
                  required
                  minLength={8}
                />
              )}
            </SettingsField>
            <SettingsField label={t("settings.inputRate")}>
              {(id) => (
                <Input
                  type="number"
                  min="0"
                  max="10000000"
                  id={id}
                  name="input"
                  key={selection}
                  defaultValue={preset.rates?.input}
                  required
                />
              )}
            </SettingsField>
            <SettingsField label={t("settings.outputRate")}>
              {(id) => (
                <Input
                  type="number"
                  min="0"
                  max="10000000"
                  id={id}
                  name="output"
                  key={selection}
                  defaultValue={preset.rates?.output}
                  required
                />
              )}
            </SettingsField>
          </div>
          {preset.provider !== "openai" && (
            <p className="text-sm text-muted-foreground">{t("settings.httpsCredentialHint")}</p>
          )}
          {preset.rates && (
            <p className="text-sm text-muted-foreground">
              {t("settings.referenceRates", { name: preset.rates.model })}
            </p>
          )}
          {add.isError && <Notice>{t("settings.failed")}</Notice>}
          <Button type="submit" className="justify-self-start" disabled={add.isPending}>
            {t("settings.add")}
          </Button>
        </form>
      </details>
    </section>
  );
}

function CredentialRow({ item, refresh }: { item: Credential; refresh: () => Promise<void> }) {
  const { client } = useConsole();
  const { t } = useMessages();
  const test = useMutation({
    mutationFn: () => client.rpc.settings.testCredential({ credentialId: item.id }),
  });
  const remove = useMutation({
    mutationFn: () => client.rpc.settings.removeCredential({ credentialId: item.id }),
    onSuccess: refresh,
  });
  return (
    <li className="grid gap-2 py-3 text-sm sm:grid-cols-[1fr_auto] sm:items-center">
      <span>
        {item.label} <span className="text-muted-foreground">{item.keyHint}</span>
      </span>
      <div className="flex flex-wrap gap-2">
        <Button
          variant="secondary"
          size="sm"
          disabled={test.isPending || remove.isPending}
          onClick={() => test.mutate()}
        >
          {t("settings.test")}
        </Button>
        <Button
          variant="secondary"
          size="sm"
          disabled={test.isPending || remove.isPending}
          onClick={() => remove.mutate()}
        >
          {t("settings.remove")}
        </Button>
      </div>
      {test.isSuccess && <span role="status">{t("settings.connectionPassed")}</span>}
      {test.isError && <Notice>{t("settings.connectionFailed")}</Notice>}
      {remove.isError && <Notice>{t("settings.failed")}</Notice>}
    </li>
  );
}
