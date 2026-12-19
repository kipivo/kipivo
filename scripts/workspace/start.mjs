import { existsSync } from "node:fs";
import { loadEnvFile } from "node:process";

const name = process.argv[2];
if (name !== "web" && name !== "api") throw new Error("Expected web or api");
const file = new URL("../../.env", import.meta.url);
if (existsSync(file)) loadEnvFile(file);

const { env } = process;
env.NODE_ENV = "production";
env.NITRO_HOST ??= env.HOST ?? "127.0.0.1";
env.NITRO_PORT ??=
  env.PORT ?? (name === "api" ? (env.API_PORT ?? "3101") : (env.WEB_PORT ?? "3100"));
await import(new URL(`../../apps/${name}/.output/server/index.mjs`, import.meta.url));
