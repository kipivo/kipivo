import { defineServerEntry } from "nitro";
import { createApi } from "./app.ts";
import { client, env } from "./database.ts";
import { createMailer } from "./mailer.ts";
import { API_PORT } from "./port.ts";

export default defineServerEntry({
  hostname: "127.0.0.1",
  port: API_PORT,
  fetch: createApi(client.db, {
    baseURL: env.BETTER_AUTH_URL,
    secret: env.BETTER_AUTH_SECRET,
    trustedPeers: env.API_TRUSTED_PROXY_IPS,
    socialProviders: env.socialProviders,
    sendEmail: env.mailer ? createMailer(env.mailer) : undefined,
  }),
});
