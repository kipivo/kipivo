import { useTranslations } from "@kipivo/i18n/web";
import { Button, KipivoIcon, TextField } from "@kipivo/ui";
import { createFileRoute } from "@tanstack/react-router";
import { Account } from "../../features/account/account.js";

export const Route = createFileRoute("/(auth)/device")({
  validateSearch: ({ user_code, error }): { user_code?: string; error?: string } => ({
    ...(typeof user_code === "string" || typeof user_code === "number"
      ? { user_code: String(user_code) }
      : {}),
    ...(typeof error === "string" && error ? { error } : {}),
  }),
  headers: () => ({
    "Cache-Control": "no-store",
    "Content-Security-Policy": "frame-ancestors 'none'",
    "Referrer-Policy": "no-referrer",
  }),
  component: Device,
});

function Device() {
  const t = useTranslations("common");
  const { user_code = "", error = "" } = Route.useSearch();
  const code = user_code.replace(/[\s-]/g, "").toUpperCase();
  if (/^[A-HJ-NP-Z2-9]{8}$/.test(code)) {
    return <Account key={code} deviceCode={code} callbackError={error || undefined} />;
  }

  return (
    <form
      method="get"
      action="/device"
      className="web-card grid w-full max-w-[25rem] gap-5 p-6 sm:p-8"
    >
      <div className="mx-auto grid size-13 place-items-center rounded-2xl border border-line bg-canvas shadow-[0_1px_2px_rgba(0,0,0,0.06)]">
        <KipivoIcon size={32} />
      </div>
      <h1 className="text-center text-2xl font-semibold tracking-[-0.03em]">
        {t("device.heading")}
      </h1>
      <TextField
        name="user_code"
        label={t("device.enter")}
        autoComplete="off"
        required
        maxLength={32}
        error={user_code ? t("device.invalid") : undefined}
      />
      <Button type="submit" matchField>
        {t("device.continue")}
      </Button>
    </form>
  );
}
