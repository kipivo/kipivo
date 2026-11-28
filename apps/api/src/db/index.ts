import { SQL } from "bun";
import { drizzle } from "drizzle-orm/bun-sql";
import * as schema from "./schema";

export const localDatabaseUrl = "postgres://kipivo:kipivo@127.0.0.1:5432/kipivo";
export function connectDb(url: string) {
  const client = new SQL(url);
  return { db: drizzle(client, { schema }), close: () => client.close() };
}
export type Db = ReturnType<typeof connectDb>["db"];
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
