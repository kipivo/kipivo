import { SQL } from "bun";
import { drizzle } from "drizzle-orm/bun-sql";

export { localDatabaseUrl } from "./env";

export function connectDb(url: string) {
  const client = new SQL(url);
  return { db: drizzle({ client }), close: () => client.close() };
}
export type Db = ReturnType<typeof connectDb>["db"];
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
