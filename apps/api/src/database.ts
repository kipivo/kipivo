import { openDatabase } from "@kipivo/db";
import { definePlugin } from "nitro";
import { apiEnv } from "./env";

export const client = openDatabase(apiEnv.DATABASE_URL);

export default definePlugin((nitro) => {
  nitro.hooks.hook("close", () => client.close());
});
