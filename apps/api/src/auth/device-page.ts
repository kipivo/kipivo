import * as m from "@kipivo/i18n/messages";
import { isLocale, type Locale } from "@kipivo/i18n/runtime";
import type { Hono } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import { html } from "hono/html";
import { z } from "zod";
import { authPath, deviceClientId, userDeviceClientId, type Auth, type AuthOptions } from "./auth";

const csrfCookie = "kipivo_device_csrf";
const userCode = z
  .string()
  .trim()
  .regex(/^[a-zA-Z0-9-]{4,32}$/);

function page(locale: Locale, content: ReturnType<typeof html>) {
  const title = m.devicePageTitle({}, { locale });
  return html`<!doctype html>
    <html lang="${locale}">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="color-scheme" content="light dark" />
        <title>${title} · Kipivo</title>
      </head>
      <body>
        <main>
          <h1>${title}</h1>
          ${content}
        </main>
      </body>
    </html>`;
}

function deviceLocale(preference: string | undefined, acceptLanguage: string | undefined): Locale {
  if (isLocale(preference)) return preference;
  return /^zh\b/i.test(acceptLanguage ?? "") ? "zh" : "en";
}

function retry(locale: Locale, message: string) {
  return page(
    locale,
    html`<p>${message}</p>
      <p><a href="/device">${m.deviceReturn({}, { locale })}</a></p>`,
  );
}

export function mountDevicePage(app: Hono, auth: Auth, options: AuthOptions) {
  const origin = new URL(options.baseUrl).origin;
  const formDestination = options.github ? "'self' https://github.com" : "'self'";
  app.use("/device", async (c, next) => {
    c.header("Cache-Control", "no-store");
    // Native form POSTs need a same-origin Origin header. Keep referrers off cross-origin requests.
    c.header("Referrer-Policy", "same-origin");
    c.header(
      "Content-Security-Policy",
      `default-src 'none'; form-action ${formDestination}; base-uri 'none'; frame-ancestors 'none'`,
    );
    if (c.req.method === "POST" && c.req.header("origin") !== origin) {
      const locale = deviceLocale(getCookie(c, "kipivo_locale"), c.req.header("accept-language"));
      return c.text(m.deviceOriginDenied({}, { locale }), 403);
    }
    return next();
  });
  app.get("/device", async (c) => {
    const locale = deviceLocale(getCookie(c, "kipivo_locale"), c.req.header("accept-language"));
    const session = await auth.api.getSession({ headers: c.req.raw.headers });
    const csrf = crypto.randomUUID();
    setCookie(c, csrfCookie, csrf, {
      httpOnly: true,
      sameSite: "Strict",
      secure: origin.startsWith("https:"),
      path: "/device",
      maxAge: 600,
    });
    if (!session)
      return c.html(
        page(
          locale,
          html`<p>${m.deviceSignInDetail({}, { locale })}</p>
            <p><a href="/sign-in?returnTo=device">${m.deviceSignInTitle({}, { locale })}</a></p>
            ${
              options.github
                ? html`<form action="/device" method="post">
                    <input type="hidden" name="csrf" value="${csrf}" />
                    <button type="submit" name="action" value="sign-in">
                      ${m.deviceSignInGithub({}, { locale })}
                    </button>
                  </form>`
                : ""
            }`,
        ),
      );
    return c.html(
      page(
        locale,
        html`<p>${m.deviceOpenInTerminal({ email: session.user.email }, { locale })}</p>
          <form action="/device" method="post">
            <input type="hidden" name="csrf" value="${csrf}" />
            <label for="user-code">${m.deviceCodeRequired({}, { locale })}</label>
            <input
              id="user-code"
              name="user_code"
              required
              minlength="4"
              maxlength="32"
              autocomplete="off"
              autocapitalize="characters"
              spellcheck="false"
            />
            <button type="submit" name="action" value="review">
              ${m.deviceReview({}, { locale })}
            </button>
          </form>`,
      ),
    );
  });
  app.post("/device", async (c) => {
    const locale = deviceLocale(getCookie(c, "kipivo_locale"), c.req.header("accept-language"));
    const form = await c.req.parseBody();
    if (!form.csrf || form.csrf !== getCookie(c, csrfCookie))
      return c.text(m.deviceInvalidForm({}, { locale }), 403);
    if (form.action === "sign-in" && options.github) {
      const response = await auth.api.signInSocial({
        body: { provider: "github", callbackURL: `${origin}/device` },
        headers: c.req.raw.headers,
        asResponse: true,
      });
      const profile = z.object({ url: z.url() }).safeParse(await response.json());
      if (!response.ok || !profile.success)
        return c.html(retry(locale, m.deviceGithubFailed({}, { locale })), 502);
      for (const cookie of response.headers.getSetCookie())
        c.header("Set-Cookie", cookie, { append: true });
      return c.redirect(profile.data.url, 303);
    }
    const code = userCode.safeParse(form.user_code);
    if (
      !code.success ||
      !["review", "approve", "approve-runner", "approve-user"].includes(String(form.action))
    )
      return c.html(retry(locale, m.deviceEnterCode({}, { locale })), 400);
    const headers = new Headers(c.req.raw.headers);
    const verifyUrl = new URL(`${authPath}/device`, origin);
    verifyUrl.searchParams.set("user_code", code.data);
    const verification = await auth.handler(
      new Request(verifyUrl, { headers: { cookie: headers.get("cookie") ?? "" } }),
    );
    const grant = z
      .object({
        client_id: z.enum([deviceClientId, userDeviceClientId]),
        status: z.literal("pending"),
        runner_name: z.string().optional(),
      })
      .safeParse(await verification.json().catch(() => null));
    if (!verification.ok || !grant.success)
      return c.html(retry(locale, m.deviceVerifyFailed({}, { locale })), 400);
    const userSession = grant.data.client_id === userDeviceClientId;
    if (form.action === "review")
      return c.html(
        page(
          locale,
          html`<p>
              ${
                userSession
                  ? m.deviceGrantSessionDescription({}, { locale })
                  : m.deviceGrantRunnerDescription(
                      { name: grant.data.runner_name ?? "" },
                      { locale },
                    )
              }
            </p>
            <form action="/device" method="post">
              <input type="hidden" name="csrf" value="${String(form.csrf)}" />
              <input type="hidden" name="user_code" value="${code.data}" />
              <button
                type="submit"
                name="action"
                value="${userSession ? "approve-user" : "approve-runner"}"
              >
                ${(userSession ? m.deviceGrantSession : m.deviceGrantRunner)({}, { locale })}
              </button>
            </form>`,
        ),
      );
    if (
      userSession
        ? form.action !== "approve-user"
        : !["approve", "approve-runner"].includes(String(form.action))
    )
      return c.text(m.devicePurposeChanged({}, { locale }), 400);
    headers.set("content-type", "application/json");
    headers.delete("content-length");
    const result = await auth.handler(
      new Request(`${origin}${authPath}/device/approve`, {
        method: "POST",
        headers,
        body: JSON.stringify({ userCode: code.data }),
      }),
    );
    return result.ok
      ? c.html(
          page(
            locale,
            html`<p>
              ${(userSession ? m.deviceApprovedSession : m.deviceApprovedRunner)({}, { locale })}
            </p>`,
          ),
        )
      : c.html(retry(locale, m.deviceApproveFailed({}, { locale })), 400);
  });
}
