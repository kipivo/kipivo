import { SQL } from "bun";
import { drizzle } from "drizzle-orm/bun-sql";

export { localDatabaseUrl } from "./env";

type UuidArrayCodecHost = {
  dialect?: {
    codecs?: {
      codecs?: {
        uuid?: {
          normalizeArray?: (value: unknown) => unknown;
        };
      };
    };
  };
};

// Bun < 1.4.4 returns PostgreSQL uuid[] columns as array literals ("{...}"), while
// drizzle-orm 1.0's bun-sql codecs only set normalizeParamArray on uuid.
function normalizeUuidArray(value: unknown): unknown {
  if (typeof value !== "string" || !value.startsWith("{") || !value.endsWith("}")) return value;
  const body = value.slice(1, -1);
  return body.length === 0 ? [] : body.split(",").map((item) => (item === "NULL" ? null : item));
}

export function connectDb(url: string) {
  const client = new SQL(url);
  const db = drizzle({ client });
  const uuidCodec = (db as unknown as UuidArrayCodecHost).dialect?.codecs?.codecs?.uuid;
  if (uuidCodec && !uuidCodec.normalizeArray) {
    uuidCodec.normalizeArray = normalizeUuidArray;
  }
  return { db, close: () => client.close() };
}
export type Db = ReturnType<typeof connectDb>["db"];
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
