import {
  providerCredentialSet,
  type ProviderCredential,
  type ServiceCapabilities,
} from "@kipivo/contract/api";
import { useLocale, useTranslations } from "@kipivo/i18n/web";
import { Badge, Button, StatusBanner, TextField } from "@kipivo/ui";
import { useEffect, useState, type SubmitEvent } from "react";
import { api } from "../account/api.js";

const search = { provider: "deepseek", purpose: "web-search" } as const;
type Action = "view" | "replace" | "remove";
type Notice = "searchSaved" | "searchRemoved" | "searchInvalid" | "searchError";

export function ConsoleServices({
  capabilities,
}: {
  capabilities: ServiceCapabilities | null | undefined;
}) {
  const t = useTranslations("common");
  const { locale } = useLocale();
  const [credential, setCredential] = useState<ProviderCredential | null>();
  const [action, setAction] = useState<Action>("view");
  const [notice, setNotice] = useState<Notice>();
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!capabilities?.webSearch) return;
    const controller = new AbortController();
    const { signal } = controller;
    void api.credentials.list(undefined, { signal }).then(
      (rows) => {
        if (signal.aborted) return;
        setCredential(
          rows.find((row) => row.provider === search.provider && row.purpose === search.purpose) ??
            null,
        );
      },
      () => {
        if (!signal.aborted) setFailed(true);
      },
    );
    return () => controller.abort();
  }, [capabilities, attempt]);

  function select(next: Action) {
    setNotice(undefined);
    setAction(next);
  }

  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const form = event.currentTarget;
    const input = providerCredentialSet.safeParse({
      ...search,
      key: new FormData(form).get("key"),
    });
    if (!input.success) {
      setNotice("searchInvalid");
      form.querySelector("input")?.focus();
      return;
    }
    // Keep the plaintext out of component state, URLs, storage and error messages.
    form.reset();
    setPending(true);
    setNotice(undefined);
    try {
      const saved = await api.credentials.set(input.data);
      setCredential(saved);
      setAction("view");
      setNotice("searchSaved");
    } catch {
      setNotice("searchError");
    } finally {
      setPending(false);
    }
  }

  async function remove() {
    if (pending || action !== "remove") return;
    setPending(true);
    setNotice(undefined);
    try {
      await api.credentials.remove(search);
      setCredential(null);
      setAction("view");
      setNotice("searchRemoved");
    } catch {
      setNotice("searchError");
    } finally {
      setPending(false);
    }
  }

  const cancel = (
    <button
      type="button"
      className="btn-ghost-sm min-h-9 px-3 text-sm"
      disabled={pending}
      onClick={() => select("view")}
    >
      {t("console.searchCancel")}
    </button>
  );
  const date = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" });

  return (
    <div className="grid min-w-0 gap-6">
      <h1 className="text-2xl leading-tight font-semibold tracking-[-0.03em] text-ink">
        {t("console.navServices")}
      </h1>
      <section
        className="web-card min-w-0 max-w-3xl"
        aria-labelledby="search-heading"
        aria-busy={pending}
      >
        <div className="grid gap-2 border-b border-line p-5 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-lg font-semibold tracking-tight text-ink" id="search-heading">
              {t("console.searchTitle")}
            </h2>
            {credential !== undefined && capabilities?.webSearch && (
              <Badge
                tone={credential ? "success" : "warning"}
                size="md"
                dot
                className="rounded-full"
              >
                {t(credential ? "console.searchConfigured" : "console.searchEmpty")}
              </Badge>
            )}
          </div>
          <p className="max-w-prose text-sm leading-relaxed text-secondary">
            {t("console.searchDescription")}
          </p>
        </div>
        <div className="grid min-w-0 gap-4 p-5 sm:p-6">
          {capabilities === null || failed ? (
            <>
              <p role="alert" className="text-sm text-destructive">
                {t("console.searchFailed")}
              </p>
              <Button
                type="button"
                className="justify-self-start"
                onClick={() => {
                  if (!capabilities) {
                    window.location.reload();
                    return;
                  }
                  setFailed(false);
                  setAttempt((value) => value + 1);
                }}
              >
                {t("console.retry")}
              </Button>
            </>
          ) : capabilities?.webSearch === false ? (
            <StatusBanner tone="info">{t("console.searchDisabled")}</StatusBanner>
          ) : credential === undefined ? (
            <p role="status" className="text-sm text-secondary">
              {t("console.searchLoad")}
            </p>
          ) : (
            <>
              {credential && (
                <dl className="grid gap-4 text-sm sm:grid-cols-3">
                  <div>
                    <dt className="text-xs text-muted">{t("console.searchKey")}</dt>
                    <dd className="mt-1 font-mono tracking-wide text-ink" dir="ltr">
                      ••••{credential.keyHint}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted">{t("console.searchUpdated")}</dt>
                    <dd className="mt-1 text-ink">{date.format(new Date(credential.updatedAt))}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted">{t("console.searchUsed")}</dt>
                    <dd className="mt-1 text-ink">
                      {credential.lastUsedAt
                        ? date.format(new Date(credential.lastUsedAt))
                        : t("console.searchUnused")}
                    </dd>
                  </div>
                </dl>
              )}
              {notice && notice !== "searchInvalid" && (
                <StatusBanner tone={notice === "searchError" ? "error" : "success"}>
                  {t(`console.${notice}`)}
                </StatusBanner>
              )}
              {!credential || action === "replace" ? (
                <form method="post" noValidate className="grid min-w-0 gap-4" onSubmit={submit}>
                  <TextField
                    type="password"
                    name="key"
                    autoComplete="off"
                    spellCheck={false}
                    required
                    label={t(credential ? "console.searchNew" : "console.searchKey")}
                    hint={t("console.searchPrivacy")}
                    disabled={pending}
                    error={notice === "searchInvalid" ? t("console.searchInvalid") : undefined}
                    onChange={() => {
                      if (notice) setNotice(undefined);
                    }}
                  />
                  <div className="flex flex-wrap items-center justify-end gap-2">
                    {credential && cancel}
                    <Button type="submit" size="sm" disabled={pending} loading={pending}>
                      {t(credential ? "console.searchReplacing" : "console.searchSave")}
                    </Button>
                  </div>
                </form>
              ) : action === "remove" ? (
                <div className="grid gap-3 border-t border-line pt-4">
                  <p role="alert" className="text-sm text-ink">
                    {t("console.searchConfirm")}
                  </p>
                  <div className="flex flex-wrap justify-end gap-2">
                    {cancel}
                    <Button
                      type="button"
                      size="sm"
                      variant="destructive"
                      loading={pending}
                      disabled={pending}
                      onClick={() => void remove()}
                    >
                      {t("console.searchConfirmButton")}
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="flex flex-wrap items-center justify-end gap-3 border-t border-line pt-4">
                  <button
                    type="button"
                    className="cursor-pointer rounded-lg px-2 py-2 text-sm text-destructive hover:underline"
                    onClick={() => select("remove")}
                  >
                    {t("console.searchRemove")}
                  </button>
                  <Button type="button" size="sm" onClick={() => select("replace")}>
                    {t("console.searchReplace")}
                  </Button>
                </div>
              )}
            </>
          )}
        </div>
      </section>
    </div>
  );
}
