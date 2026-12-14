import { Button, Input } from "@kipivo/ui/web";
import { Link } from "@tanstack/react-router";

import { ProviderGlyph } from "./provider-glyph";
import type { AuthFormState } from "./use-auth-form";

export function EmailCredentials({
  busy,
  handleProviderSelect,
  activeProvider,
  t,
  handleSubmit,
  method,
  passwordId,
  passwordHintId,
  feedbackId,
  errorField,
  clearFieldError,
  showPassword,
  setShowPassword,
  feedback,
  submitting,
  submit,
  missingPkce,
}: NonNullable<AuthFormState["credentials"]>) {
  const passwordDescribedBy =
    [method === "signup" ? passwordHintId : null, errorField === "password" ? feedbackId : null]
      .filter(Boolean)
      .join(" ") || undefined;

  return (
    <>
      <div className="mt-5 grid grid-cols-1 gap-2 sm:grid-cols-2">
        {(["github", "google"] as const).map((provider) => (
          <Button
            key={provider}
            icon={<ProviderGlyph id={provider} />}
            className="h-9"
            variant="secondary"
            loading={activeProvider === provider}
            disabled={busy || missingPkce}
            onClick={() => void handleProviderSelect(provider)}
          >
            {activeProvider === provider
              ? t("auth.connecting")
              : provider === "github"
                ? "GitHub"
                : "Google"}
          </Button>
        ))}
      </div>
      <div className="my-4 flex items-center gap-3 text-[11px] text-muted-foreground">
        <span className="h-px flex-1 bg-border" />
        {t("auth.or")}
        <span className="h-px flex-1 bg-border" />
      </div>
      <form
        method="post"
        noValidate
        className="space-y-3 text-xs font-medium"
        onSubmit={(event) => void handleSubmit(event)}
      >
        {method === "signup" && (
          <label className="grid gap-1.5">
            {t("common.fullName")}
            <Input
              name="name"
              autoComplete="name"
              maxLength={80}
              required
              disabled={busy}
              aria-invalid={errorField === "name"}
              aria-describedby={errorField === "name" ? feedbackId : undefined}
              onChange={() => clearFieldError("name")}
            />
          </label>
        )}
        <label className="grid gap-1.5">
          {t("common.email")}
          <Input
            name="email"
            type="email"
            autoComplete="email"
            placeholder="you@example.com"
            required
            disabled={busy}
            aria-invalid={errorField === "email"}
            aria-describedby={errorField === "email" ? feedbackId : undefined}
            onChange={() => clearFieldError("email")}
          />
        </label>
        {method !== "magic" && (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <label htmlFor={passwordId}>{t("common.password")}</label>
              {method === "signin" && (
                <Link
                  to="/forgot-password"
                  className="rounded text-[11px] text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
                >
                  {t("auth.forgot")}
                </Link>
              )}
            </div>
            <div className="relative">
              <Input
                id={passwordId}
                name="password"
                className="pr-24"
                type={showPassword ? "text" : "password"}
                autoComplete={method === "signup" ? "new-password" : "current-password"}
                maxLength={128}
                required
                disabled={busy}
                aria-invalid={errorField === "password"}
                aria-describedby={passwordDescribedBy}
                onChange={() => clearFieldError("password")}
              />
              <button
                type="button"
                aria-pressed={showPassword}
                className="absolute top-1/2 right-2 -translate-y-1/2 cursor-pointer rounded px-2 py-1 text-xs text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
                onClick={() => setShowPassword(!showPassword)}
              >
                {showPassword ? t("auth.hide") : t("auth.show")}
              </button>
            </div>
            {method === "signup" && (
              <p id={passwordHintId} className="text-[11px] font-normal text-muted-foreground">
                {t("auth.passwordHint")}
              </p>
            )}
          </div>
        )}
        {feedback}
        <Button
          type="submit"
          loading={submitting}
          disabled={busy || missingPkce}
          className="mt-1 h-9 w-full"
        >
          {submitting ? t("auth.busy") : submit}
        </Button>
      </form>
    </>
  );
}
