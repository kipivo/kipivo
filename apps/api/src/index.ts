import { defineServerEntry } from "nitro";
import { createApi } from "./app.js";
import { client, env } from "./database.js";
import { createMailer } from "./mailer.js";
import { API_PORT } from "./port.js";

export default defineServerEntry({
  hostname: "127.0.0.1",
  port: API_PORT,
  fetch: createApi(client.db, {
    baseURL: env.BETTER_AUTH_URL,
    secret: env.BETTER_AUTH_SECRET,
    trustedPeers: env.API_TRUSTED_PROXY_IPS,
    socialProviders: env.socialProviders,
    sendEmail: env.mailer ? createMailer(env.mailer) : undefined,
    relay: env.relay,
  }),
});
