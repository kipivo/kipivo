import { defineServerEntry } from "nitro";
import { createApi } from "./app";
import { client } from "./database";
import { apiEnv } from "./env";

async function start() {
  try {
    const fetch = createApi(client.db, apiEnv.BETTER_AUTH_URL, apiEnv.BETTER_AUTH_SECRET);
    await client.healthCheck();
    return fetch;
  } catch (error) {
    await client.close();
    throw error;
  }
}

export default defineServerEntry({
  hostname: "127.0.0.1",
  port: apiEnv.PORT,
  fetch: await start(),
});
