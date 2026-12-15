import { openDatabase, type OpenDatabaseOptions } from "@kipivo/db";
import { definePlugin } from "nitro";
import { apiEnv } from "./runtime";

export const apiDatabaseOptions = {
  postgresOptions: {
    queue_timeout: 5,
    query_timeout: 10,
    cancel_timeout: 2,
    connection: {
      statement_timeout: 10_000,
    },
  },
} satisfies OpenDatabaseOptions;

export const client = openDatabase(apiEnv.DATABASE_URL, apiDatabaseOptions);

export default definePlugin((nitro) => {
  nitro.hooks.hook("close", () => client.close());
});
