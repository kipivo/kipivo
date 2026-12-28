import { authClient } from "@kipivo/auth/client";
import { useTranslations } from "@kipivo/i18n/web";
import { Button, KipivoIcon, LoadingSpinnerRow, Skeleton, Spinner } from "@kipivo/ui";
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
    <div className="web-card w-full min-w-0 max-w-[25rem] p-6 text-center sm:p-8">
      <div className="mx-auto grid size-13 place-items-center rounded-2xl border border-line bg-canvas shadow-[0_1px_2px_rgba(0,0,0,0.06)]">
        <KipivoIcon size={32} />
      </div>
      <h1 className="mt-5 text-2xl font-semibold tracking-[-0.03em] text-balance">
        {t("device.heading")}
      </h1>
      {status === "checking" ? (
        <div className="mt-5 grid gap-4">
          <LoadingSpinnerRow label={t("device.checking")} size={16} />
          <Skeleton width="100%" height={68} radius={12} />
          <div className="grid gap-2">
            <Skeleton width="80%" height={12} radius={4} className="mx-auto" />
            <Skeleton width="60%" height={12} radius={4} className="mx-auto" />
          </div>
        </div>
      ) : status === "ready" || busy ? (
        <>
          <p className="mt-3 text-sm text-secondary wrap-anywhere">
            {t("device.account", { email })}
          </p>
          <p className="my-5 rounded-xl border border-line bg-canvas py-4 font-mono text-3xl font-semibold tracking-[0.2em] tabular-nums">
            {code.slice(0, 4)}-{code.slice(4)}
          </p>
          <p className="text-sm leading-relaxed text-secondary text-pretty">
            {t("device.warning")}
          </p>
          <div className="mt-6 grid gap-2.5">
            <Button
              disabled={busy}
              loading={status === "approve"}
              onClick={() => decide("approve")}
              matchField
            >
              {t("device.approve")}
            </Button>
            <button
              className="btn-secondary inline-flex w-full items-center justify-center gap-2"
              disabled={busy}
              aria-busy={status === "deny" || undefined}
              onClick={() => decide("deny")}
            >
              {status === "deny" && <Spinner size={14} />}
              <span>{t("device.deny")}</span>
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
            <Link to="/console" className="mt-6 inline-block text-sm underline underline-offset-4">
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
