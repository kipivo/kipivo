import { Badge, Button, Input } from "@kipivo/ui/web";

import type { AuthFormState } from "./use-auth-form";

export function MagicLinkVerification({
  handleVerifyMagicLink,
  tokenId,
  t,
  preview,
  magicPendingEmail,
  magicTokenInput,
  setMagicTokenInput,
  feedback,
  busy,
  submitting,
  changeMethod,
}: NonNullable<AuthFormState["verification"]>) {
  return (
    <form
      method="post"
      className="mt-5 space-y-3 rounded-lg border border-border bg-muted/35 p-4 text-xs"
      onSubmit={(event) => {
        event.preventDefault();
        void handleVerifyMagicLink();
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label htmlFor={tokenId} className="font-semibold">
          {t("auth.verify")}
        </label>
        {preview && <Badge tone="warning">{t("auth.preview")}</Badge>}
      </div>
      <p className="break-words leading-5 text-muted-foreground">
        {t.rich(
          "auth.verifyText",
          { strong: (children) => <strong>{children}</strong> },
          { email: magicPendingEmail || t("auth.emailLink") },
        )}
      </p>
      <Input
        id={tokenId}
        autoComplete="one-time-code"
        value={magicTokenInput}
        required
        onChange={(event) => setMagicTokenInput(event.target.value)}
        placeholder={t("auth.placeholder")}
      />
      {feedback}
      <Button type="submit" className="w-full" disabled={busy}>
        {submitting ? t("auth.busy") : t("auth.submit")}
      </Button>
      <Button
        variant="ghost"
        size="sm"
        className="w-full"
        disabled={busy}
        onClick={() => changeMethod("magic")}
      >
        {t("auth.resend")}
      </Button>
    </form>
  );
}
