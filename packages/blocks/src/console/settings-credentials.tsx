import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import type { RpcOutput } from "@kipivo/protocol";
import { Button, Disclosure, Input, Notice, Select } from "@kipivo/ui";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { useConsole } from "./context";
import { credentialPresets } from "./credential-presets";
import { SettingsField } from "./settings-field";

type Credential = RpcOutput["settings"]["listCredentials"][number];

export function ModelCredentials({
  credentials,
  refresh,
}: {
  credentials: Credential[];
  refresh: () => Promise<void>;
}) {
  const { client } = useConsole();
  const { t } = useLocale();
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
    <section className="grid gap-4 rounded-panel border border-border bg-card p-4 sm:p-5">
      <h2 className="font-semibold">{t(m.settingsCredentials)}</h2>
      {credentials.length > 0 && (
        <ul className="divide-y divide-border">
          {credentials.map((item) => (
            <CredentialRow key={item.id} item={item} refresh={refresh} />
          ))}
        </ul>
      )}
      <Disclosure summaryClassName="text-sm font-medium" summary={t(m.settingsAdd)}>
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
            <SettingsField label={t(m.settingsProvider)}>
              {(id) => (
                <Select
                  id={id}
                  value={selection}
                  onValueChange={(next) => {
                    if (Object.hasOwn(credentialPresets, next))
                      setSelection(next as typeof selection);
                  }}
                  items={Object.entries(credentialPresets).map(([value, item]) => ({
                    value,
                    label:
                      value === "compatible"
                        ? t(m.settingsCompatible)
                        : value === "ollama"
                          ? t(m.settingsOllamaGateway)
                          : item.label,
                  }))}
                />
              )}
            </SettingsField>
            <SettingsField label={t(m.settingsLabel)}>
              {(id) => (
                <Input key={selection} id={id} name="label" defaultValue={preset.label} required />
              )}
            </SettingsField>
            {preset.provider !== "openai" && (
              <SettingsField label={t(m.settingsBaseUrl)}>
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
            <SettingsField label={t(m.settingsApiKey)}>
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
            <SettingsField label={t(m.settingsInputRate)}>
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
            <SettingsField label={t(m.settingsOutputRate)}>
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
            <p className="text-sm text-muted-foreground">{t(m.settingsHttpsCredentialHint)}</p>
          )}
          {preset.rates && (
            <p className="text-sm text-muted-foreground">
              {t(m.settingsReferenceRates, { name: preset.rates.model })}
            </p>
          )}
          {add.isError && <Notice>{t(m.settingsFailed)}</Notice>}
          <Button type="submit" className="justify-self-start" disabled={add.isPending}>
            {t(m.settingsAdd)}
          </Button>
        </form>
      </Disclosure>
    </section>
  );
}

function CredentialRow({ item, refresh }: { item: Credential; refresh: () => Promise<void> }) {
  const { client } = useConsole();
  const { t } = useLocale();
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
          {t(m.settingsTest)}
        </Button>
        <Button
          variant="secondary"
          size="sm"
          disabled={test.isPending || remove.isPending}
          onClick={() => remove.mutate()}
        >
          {t(m.settingsRemove)}
        </Button>
      </div>
      {test.isSuccess && <span role="status">{t(m.settingsConnectionPassed)}</span>}
      {test.isError && <Notice>{t(m.settingsConnectionFailed)}</Notice>}
      {remove.isError && <Notice>{t(m.settingsFailed)}</Notice>}
    </li>
  );
}
