import { SQL } from "bun";
import { drizzle } from "drizzle-orm/bun-sql";
import * as schema from "./schema";

export { localDatabaseUrl } from "./env";

export function connectDb(url: string) {
  const client = new SQL(url);
  return { db: drizzle(client, { schema }), close: () => client.close() };
}
export type Db = ReturnType<typeof connectDb>["db"];
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
