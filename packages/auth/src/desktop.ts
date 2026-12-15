import { createHash, randomBytes } from "node:crypto";
import { symmetricDecrypt, symmetricEncrypt } from "better-auth/crypto";
import type { createAuth, SocialProvider } from "./server";

type Auth = ReturnType<typeof createAuth>;
type Start = { provider: SocialProvider; port: number; challenge: string; link: boolean };
const digest = (value: string) => createHash("sha256").update(value).digest("base64url");
const privateHeaders = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" };
const failed = (error = "oauth_failed", status = 400) =>
  Response.json({ error }, { status, headers: privateHeaders });

function requestHeaders(req: Request, origin: string) {
  return new Headers({
    "content-type": "application/json",
    origin,
    cookie: req.headers.get("cookie") ?? "",
    "user-agent": req.headers.get("user-agent") ?? "Kipivo",
  });
}

// Better Auth owns provider PKCE, state validation and the signed state cookie.
// Only the initiating Go client holds that cookie and the second PKCE verifier.
export function desktopOAuth(auth: Auth, origin: string) {
  const base = origin + "/api/auth";
  const success = origin + "/desktop-complete";
  const failure = origin + "/desktop-denied";
  const stateKey = (state: string) => "kipivo-desktop:" + digest(state);
  const ticketKey = (ticket: string, challenge: string) =>
    "kipivo-exchange:" + digest(ticket + "." + challenge);

  async function start(req: Request, input: Start) {
    const { provider, link } = input;
    const headers = requestHeaders(req, origin);
    if (!link) headers.delete("cookie");
    const result = await auth.handler(
      new Request(base + (link ? "/link-social" : "/sign-in/social"), {
        method: "POST",
        headers,
        body: JSON.stringify({
          provider,
          disableRedirect: true,
          callbackURL: success,
          errorCallbackURL: failure,
        }),
      }),
    );
    if (link && (result.status === 401 || result.status === 403))
      return failed("reauthenticate", result.status);
    if (!result.ok) return failed();
    const data = (await result.json()) as { url?: string };
    const state = data.url && URL.parse(data.url)?.searchParams.get("state");
    const cookies = result.headers.getSetCookie();
    if (!state || !cookies.length) return failed();
    const { internalAdapter } = await auth.$context;
    await internalAdapter.createVerificationValue({
      identifier: stateKey(state),
      value: JSON.stringify(input),
      expiresAt: new Date(Date.now() + 300_000),
    });
    const response = Response.json({ url: data.url }, { headers: privateHeaders });
    for (const cookie of cookies) response.headers.append("set-cookie", cookie);
    return response;
  }

  // Browser callbacks without a desktop marker continue through Better Auth.
  // Exchange only a short-lived handle on loopback, never a provider code or cookie.
  async function redirect(provider: string, params: URLSearchParams) {
    const state = params.get("state");
    if (!state || state.length > 256) return;
    const { internalAdapter, secret } = await auth.$context;
    const marker = await internalAdapter.consumeVerificationValue(stateKey(state));
    if (!marker) return;
    const flow = JSON.parse(marker.value) as Start;
    if (flow.provider !== provider) return failed();
    const target = new URL(`http://127.0.0.1:${flow.port}/oauth/callback`);
    target.searchParams.set("state", state);
    const code = params.get("code");
    if (!code || code.length > 4096 || params.has("error")) {
      target.searchParams.set(
        "error",
        params.get("error") === "access_denied" ? "cancelled" : "oauth_failed",
      );
    } else {
      const ticket = randomBytes(32).toString("base64url");
      const callback = new URL(base + "/callback/" + provider);
      callback.searchParams.set("state", state);
      callback.searchParams.set("code", code);
      const issuer = params.get("iss");
      if (issuer) callback.searchParams.set("iss", issuer);
      const value = await symmetricEncrypt({
        key: "kipivo-desktop:" + secret,
        data: JSON.stringify({ url: callback.href, link: flow.link }),
      });
      await internalAdapter.createVerificationValue({
        identifier: ticketKey(ticket, flow.challenge),
        value,
        expiresAt: new Date(Date.now() + 60_000),
      });
      target.searchParams.set("ticket", ticket);
    }
    return new Response(null, {
      status: 302,
      headers: { ...privateHeaders, location: target.href },
    });
  }

  async function exchange(req: Request, ticket: string, verifier: string) {
    const { internalAdapter, secret, authCookies } = await auth.$context;
    const entry = await internalAdapter.consumeVerificationValue(
      ticketKey(ticket, digest(verifier)),
    );
    if (!entry) return failed("expired");
    const { url, link } = JSON.parse(
      await symmetricDecrypt({ key: "kipivo-desktop:" + secret, data: entry.value }),
    ) as { url: string; link: boolean };
    const result = await auth.handler(new Request(url, { headers: requestHeaders(req, origin) }));
    const location = result.headers.get("location");
    if (result.status !== 302 || location !== success) {
      const error = location && URL.parse(location)?.searchParams.get("error");
      if (error === "account_not_linked") return failed("link_required");
      if (
        error === "email_does_not_match" ||
        error === "email_not_verified" ||
        error === "email_not_found"
      )
        return failed("verify_email");
      return failed();
    }
    if (link) return Response.json({ linked: true }, { headers: privateHeaders });
    const cookie = result.headers
      .getSetCookie()
      .find((item) => item.startsWith(authCookies.sessionToken.name + "="));
    if (!cookie) return failed();
    const verified = await auth.api.getSession({
      headers: new Headers({ cookie: cookie.split(";")[0]! }),
    });
    if (!verified) return failed();
    const { id, email, name } = verified.user;
    return Response.json(
      { user: { id, email, name } },
      { headers: { ...privateHeaders, "set-cookie": cookie } },
    );
  }
  return { start, redirect, exchange };
}
