import { serviceAddress } from "@kipivo/config/services";
import { defineServerEntry } from "nitro";
import { createApi } from "./app.js";
import { client, env } from "./database.js";
import { createMailer } from "./mailer.js";

const { host, port } = serviceAddress("api", process.env);

export default defineServerEntry({
  hostname: host,
  port,
  fetch: createApi(client.db, {
    baseURL: env.APP_URL,
    secret: env.BETTER_AUTH_SECRET,
    trustedPeers: env.API_TRUSTED_PROXY_IPS,
    socialProviders: env.socialProviders,
    sendEmail: env.mailer ? createMailer(env.mailer) : undefined,
    relay: env.relay,
    credentialEncryptionKey: env.CREDENTIALS_KEY,
    webSearchEnabled: env.WEB_SEARCH_ENABLED,
  }),
});
