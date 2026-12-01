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

function page(content: ReturnType<typeof html>) {
  return html`<!doctype html>
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>Authorize Kipivo CLI · Kipivo</title>
      </head>
      <body>
        <main>
          <h1>Authorize Kipivo CLI</h1>
          ${content}
        </main>
      </body>
    </html>`;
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
    if (c.req.method === "POST" && c.req.header("origin") !== origin)
      return c.text("Origin not allowed", 403);
    return next();
  });
  app.get("/device", async (c) => {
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
          html`<p>
              <a href="/sign-in?returnTo=device">Sign in to Kipivo</a> to authorize a device.
            </p>
            ${
              options.github
                ? html`<form action="/device" method="post">
                    <input type="hidden" name="csrf" value="${csrf}" />
                    <button type="submit" name="action" value="sign-in">Sign in with GitHub</button>
                  </form>`
                : ""
            }`,
        ),
      );
    return c.html(
      page(
        html` <p>
            Enter the code shown in your terminal to authorize a device for ${session.user.email}.
          </p>
          <form action="/device" method="post">
            <input type="hidden" name="csrf" value="${csrf}" />
            <label for="user-code">Code from your terminal (required)</label>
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
            <button type="submit" name="action" value="review">Review request</button>
          </form>`,
      ),
    );
  });
  app.post("/device", async (c) => {
    const form = await c.req.parseBody();
    if (!form.csrf || form.csrf !== getCookie(c, csrfCookie))
      return c.text("Invalid form token. Reload the page and try again.", 403);
    if (form.action === "sign-in" && options.github) {
      const response = await auth.api.signInSocial({
        body: { provider: "github", callbackURL: `${origin}/device` },
        headers: c.req.raw.headers,
        asResponse: true,
      });
      const profile = z.object({ url: z.url() }).safeParse(await response.json());
      if (!response.ok || !profile.success)
        return c.html(
          page(
            html`<p>
              GitHub sign-in could not be started. Return to
              <a href="/device">device sign-in</a> and try again.
            </p>`,
          ),
          502,
        );
      for (const cookie of response.headers.getSetCookie())
        c.header("Set-Cookie", cookie, { append: true });
      return c.redirect(profile.data.url, 303);
    }
    const code = userCode.safeParse(form.user_code);
    if (
      !code.success ||
      !["review", "approve", "approve-runner", "approve-user"].includes(String(form.action))
    )
      return c.html(
        page(
          html`<p>
            Return to <a href="/device">device sign-in</a> and enter the code shown in your
            terminal.
          </p>`,
        ),
        400,
      );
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
      return c.html(
        page(
          html`<p>
            The code could not be verified. Check the code in your terminal and
            <a href="/device">try again</a>.
          </p>`,
        ),
        400,
      );
    const userSession = grant.data.client_id === userDeviceClientId;
    if (form.action === "review")
      return c.html(
        page(
          html`<p>
              ${
                userSession
                  ? "Authorize a CLI user session with access to your Kipivo workspaces."
                  : `Register runner ${grant.data.runner_name ?? ""} to execute workspace runs.`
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
                ${userSession ? "Authorize CLI session" : "Approve runner"}
              </button>
            </form>`,
        ),
      );
    if (
      userSession
        ? form.action !== "approve-user"
        : !["approve", "approve-runner"].includes(String(form.action))
    )
      return c.text("The request purpose changed. Review the code again.", 400);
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
            html`<p>
              ${userSession ? "CLI session authorized." : "Runner approved."} Return to your
              terminal to finish connecting.
            </p>`,
          ),
        )
      : c.html(
          page(
            html`<p>
              The code could not be approved. Check the code in your terminal and
              <a href="/device">try again</a>.
            </p>`,
          ),
          400,
        );
  });
}
