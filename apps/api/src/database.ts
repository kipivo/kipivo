import { openDatabase } from "@kipivo/db";
import { definePlugin } from "nitro";
import { loadApiEnv, loadDevAuth } from "./env.ts";

async function connect() {
  if (import.meta.dev && !process.env.DATABASE_URL) {
    const env = loadDevAuth(process.env);
    const { createTestDatabase } = await import("@kipivo/db/testing");
    return { env, client: await createTestDatabase() };
  }
  const env = loadApiEnv(process.env);
  const client = openDatabase(env.DATABASE_URL);
  try {
    await client.healthCheck();
    return { env, client };
  } catch {
    await client.close();
    throw new Error("Unable to connect to PostgreSQL. Check DATABASE_URL.");
  }
}

export const { env, client } = await connect();

export default definePlugin((nitro) => {
  nitro.hooks.hook("close", () => client.close());
});
