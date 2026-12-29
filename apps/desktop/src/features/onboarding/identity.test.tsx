import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { AccountInfo } from "../../bindings.gen.js";
import { labels, type Locale } from "../../i18n/index.js";
import { IdentityGate } from "./identity.js";

function render(
  status: string,
  values: Partial<AccountInfo> = {},
  locale: Locale = "en",
  busy = false,
) {
  const viewer: AccountInfo = {
    status,
    origin: "https://example.test",
    epoch: 0,
    name: "",
    email: "",
    code: "",
    expires: 0,
    next: 0,
    note: "",
    hasLocalHistory: false,
    hasLocalTasks: false,
    ...values,
  };
  return renderToStaticMarkup(
    <IdentityGate
      viewer={viewer}
      t={labels(locale)}
      locale={locale}
      busy={busy}
      account={async () => true}
      cancelLogin={async () => {}}
    >
      <section>Private workspace</section>
    </IdentityGate>,
  );
}

describe("desktop identity choice", () => {
  it("mounts the workspace only for a local profile or a verified account", () => {
    for (const status of ["local", "signedIn"]) {
      const markup = render(status);
      expect(markup).toContain("Private workspace");
      expect(markup).not.toContain("identity-setup");
    }
    for (const status of ["setup", "offline", "", "guest", "unknown"]) {
      expect(render(status)).not.toContain("Private workspace");
    }
  });

  it("keeps local use available when the account site is unavailable", () => {
    for (const locale of ["en", "zh-CN"] as const) {
      const t = labels(locale);
      const choice = render("setup", {}, locale);
      expect(choice).toContain(t.signInToKipivo);
      expect(choice).toContain(t.chooseLocal);
      const local = render("setup", { origin: "" }, locale);
      expect(local).toContain(t.chooseLocal);
      expect(local).not.toContain('data-test="signin"');
      expect(local).toContain(t.accountOff);
    }
  });

  it("allows cancellation while polling, without switching profiles mid-flow", () => {
    const approval = render("setup", { code: "FIXTURE1", expires: 90_000 }, "en", true);
    expect(approval).toContain("FIXTURE1");
    expect(approval).toContain("https://example.test/device");
    expect(approval).toContain('data-test="visit-login"');
    expect(approval).toMatch(/<button[^>]*data-test="cancel-login"[^>]*>/);
    expect(approval).not.toMatch(
      /<button[^>]*(?:disabled[^>]*cancel-login|cancel-login[^>]*disabled)/,
    );
    expect(approval).not.toContain("choose-local");
    expect(approval).not.toContain('data-test="signin"');
    const expired = render("setup", { note: "expired" });
    expect(expired).toContain(labels("en").accountStatus.expired);
    expect(expired).toContain("choose-local");
    expect(expired).toContain('data-test="signin"');
  });

  it("keeps unverified sessions separate from local profiles and handles storage errors", () => {
    const offline = render("offline", { note: "retry" });
    expect(offline).toContain("retry-account");
    expect(offline).toContain("signout");
    expect(offline).not.toContain("choose-local");
    for (const status of ["offline", "setup"]) {
      const inaccessible = render(status, { note: "storage", origin: "" });
      expect(inaccessible).toContain("retry-account");
      expect(inaccessible).not.toContain("signout");
      expect(inaccessible).not.toContain("choose-local");
      expect(inaccessible).toContain(labels("en").accountStatus.storage);
    }
    expect(render("setup", { note: "constructor" })).not.toContain("constructor");
  });
});
