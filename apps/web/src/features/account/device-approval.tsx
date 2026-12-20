import { authClient } from "@kipivo/auth/client";
import { useTranslations } from "@kipivo/i18n/web";
import { Button, KipivoIcon } from "@kipivo/ui";
import { Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";

type Status =
  | "checking"
  | "ready"
  | "approve"
  | "deny"
  | "approved"
  | "denied"
  | "invalid"
  | "unavailable"
  | "tooManyAttempts"
  | "session";

function failure(status: number): Status {
  if (status === 429) return "tooManyAttempts";
  if (status === 401) return "session";
  return status >= 500 || !status ? "unavailable" : "invalid";
}

export function DeviceApproval({ code, email }: { code: string; email: string }) {
  const t = useTranslations("common");
  const [status, setStatus] = useState<Status>("checking");

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void authClient.device({ query: { user_code: code }, fetchOptions: { signal } }).then(
      ({ data, error }) => {
        if (signal.aborted) return;
        if (error) return setStatus(failure(error.status));
        if (data.status !== "pending" || data.client_id !== "kipivo-desktop" || data.scope) {
          return setStatus("invalid");
        }
        setStatus("ready");
      },
      () => {
        if (!signal.aborted) setStatus("unavailable");
      },
    );
    return () => controller.abort();
  }, [code]);

  async function decide(action: "approve" | "deny") {
    if (status !== "ready") return;
    setStatus(action);
    try {
      const { error } = await authClient.device[action]({ userCode: code });
      setStatus(error ? failure(error.status) : action === "approve" ? "approved" : "denied");
    } catch {
      setStatus("unavailable");
    }
  }

  const busy = status === "approve" || status === "deny";
  const done = status === "approved" || status === "denied";
  return (
    <div className="w-full min-w-0 max-w-[22rem] text-center">
      <KipivoIcon size={84} className="mx-auto" />
      <h1 className="mt-4 text-2xl font-semibold tracking-tight text-balance">
        {t("device.heading")}
      </h1>
      {status === "checking" ? (
        <p role="status" className="mt-4 text-secondary">
          {t("device.checking")}
        </p>
      ) : status === "ready" || busy ? (
        <>
          <p className="mt-3 text-sm text-secondary wrap-anywhere">
            {t("device.account", { email })}
          </p>
          <p className="my-5 rounded-xl border border-line bg-surface py-4 font-mono text-3xl font-semibold tracking-widest">
            {code.slice(0, 4)}-{code.slice(4)}
          </p>
          <p className="text-sm text-pretty">{t("device.warning")}</p>
          <div className="mt-6 grid gap-2">
            <Button
              disabled={busy}
              loading={status === "approve"}
              onClick={() => decide("approve")}
              matchField
            >
              {t("device.approve")}
            </Button>
            <button
              className="cursor-pointer rounded-lg py-3 text-sm font-medium hover:bg-hover"
              disabled={busy}
              onClick={() => decide("deny")}
            >
              {t("device.deny")}
            </button>
          </div>
        </>
      ) : (
        <>
          <p role={done ? "status" : "alert"} className="mt-4 text-pretty">
            {done || status === "invalid" || status === "session"
              ? t(`device.${status}`)
              : t(`error.${status}`)}
          </p>
          {done || status === "invalid" ? (
            <Link to="/" className="mt-6 inline-block text-sm underline underline-offset-4">
              {t("returnHome")}
            </Link>
          ) : (
            <button
              className="mt-6 cursor-pointer text-sm underline underline-offset-4"
              onClick={() => window.location.reload()}
            >
              {t("device.retry")}
            </button>
          )}
        </>
      )}
    </div>
  );
}
