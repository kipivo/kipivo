import { useTranslations } from "@kipivo/i18n/web";
import { Button } from "@kipivo/ui";
import { Link, useNavigate } from "@tanstack/react-router";
import { useState, type SubmitEvent } from "react";
import { isValidDeviceCode, normalizeDeviceCode } from "../account/session-utils.js";

export function ConsoleDeviceCard() {
  const navigate = useNavigate();
  const t = useTranslations("common");
  const [deviceInput, setDeviceInput] = useState("");
  const [deviceError, setDeviceError] = useState(false);

  function submitDeviceCode(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const normalized = normalizeDeviceCode(deviceInput);
    if (!isValidDeviceCode(normalized)) {
      setDeviceError(true);
      return;
    }
    setDeviceError(false);
    void navigate({ to: "/device", search: { user_code: normalized } });
  }

  return (
    <section className="web-card p-5 sm:p-6">
      <h2 className="text-sm font-semibold tracking-[-0.015em] text-ink">
        {t("console.devicePanelTitle")}
      </h2>
      <p className="mt-1.5 text-xs leading-relaxed text-secondary">
        {t("console.devicePanelBody")}
      </p>
      <form noValidate className="mt-4 grid gap-2.5" onSubmit={submitDeviceCode}>
        <label htmlFor="console-device-code" className="sr-only">
          {t("device.enter")}
        </label>
        <input
          id="console-device-code"
          name="user_code"
          type="text"
          value={deviceInput}
          onChange={(event) => {
            setDeviceInput(event.target.value);
            if (deviceError) setDeviceError(false);
          }}
          placeholder={t("console.deviceCodePlaceholder")}
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          maxLength={32}
          aria-invalid={deviceError || undefined}
          className="h-10 w-full rounded-xl border border-input bg-canvas px-3.5 font-mono text-sm tracking-[0.14em] text-ink uppercase outline-none transition-colors placeholder:tracking-[0.14em] placeholder:text-secondary/60 focus-visible:border-ink/45"
        />
        {deviceError && (
          <p role="alert" className="text-xs text-destructive">
            {t("device.invalid")}
          </p>
        )}
        <Button type="submit" className="h-9.5 text-sm" matchField>
          {t("device.continue")}
        </Button>
      </form>
      <div className="mt-3 border-t border-line pt-3">
        <Link
          to="/device"
          className="text-xs font-medium text-secondary underline-offset-4 transition-colors hover:text-ink hover:underline"
        >
          {t("console.deviceOpenPage")}
        </Link>
      </div>
    </section>
  );
}
