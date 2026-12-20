import { useTranslations } from "@kipivo/i18n/web";
import { Button, KipivoIcon, TextField } from "@kipivo/ui";
import { createFileRoute } from "@tanstack/react-router";
import { Account } from "../features/account/account.tsx";

export const Route = createFileRoute("/device")({
  validateSearch: ({ user_code, error }) => ({
    user_code:
      typeof user_code === "string" || typeof user_code === "number" ? String(user_code) : "",
    error: typeof error === "string" ? error : "",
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
  const { user_code, error } = Route.useSearch();
  const code = user_code.replace(/[\s-]/g, "").toUpperCase();
  if (/^[A-HJ-NP-Z2-9]{8}$/.test(code)) {
    return <Account key={code} deviceCode={code} callbackError={error || undefined} />;
  }

  return (
    <form method="get" action="/device" className="grid w-full max-w-[22rem] gap-5">
      <KipivoIcon size={84} className="mx-auto" />
      <h1 className="text-center text-2xl font-semibold">{t("device.heading")}</h1>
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
