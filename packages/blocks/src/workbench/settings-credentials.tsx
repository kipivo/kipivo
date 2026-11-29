import type { RpcOutput } from "@kipivo/protocol";
import { Button, Input, Notice } from "@kipivo/ui";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { useMessages } from "../shared";
import { useWorkbench } from "./context";
import { control, SettingsField } from "./settings-field";

type Credential = RpcOutput["settings"]["listCredentials"][number];

export function ModelCredentials({
  credentials,
  refresh,
}: {
  credentials: Credential[];
  refresh: () => Promise<void>;
}) {
  const { client } = useWorkbench();
  const { t } = useMessages();
  const [compatible, setCompatible] = useState(false);
  const add = useMutation({
    mutationFn: (form: FormData) =>
      client.rpc.settings.addCredential({
        provider: compatible ? "openai_compatible" : "openai",
        apiKey: String(form.get("key")),
        label: String(form.get("label")),
        baseUrl: compatible ? String(form.get("url")).trim() : null,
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
                setCompatible(false);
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
                  value={compatible ? "compatible" : "openai"}
                  onChange={(event) => setCompatible(event.target.value === "compatible")}
                >
                  <option value="openai">OpenAI</option>
                  <option value="compatible">{t("settings.compatible")}</option>
                </select>
              )}
            </SettingsField>
            <SettingsField label={t("settings.label")}>
              {(id) => <Input id={id} name="label" required />}
            </SettingsField>
            {compatible && (
              <SettingsField label={t("settings.baseUrl")}>
                {(id) => <Input type="url" id={id} name="url" required />}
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
              {(id) => <Input type="number" min="0" max="10000000" id={id} name="input" required />}
            </SettingsField>
            <SettingsField label={t("settings.outputRate")}>
              {(id) => (
                <Input type="number" min="0" max="10000000" id={id} name="output" required />
              )}
            </SettingsField>
          </div>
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
  const { client } = useWorkbench();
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
