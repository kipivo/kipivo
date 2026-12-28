import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseEnv } from "node:util";
import {
  type ServiceName,
  applyServiceEnv,
  docsListener,
  servicePresets,
} from "@kipivo/config/env";
import { serviceListener } from "@kipivo/config/services";

export function isService(name: string | undefined): name is ServiceName {
  return name !== undefined && Object.hasOwn(servicePresets, name);
}

export function readCheckout(file: string) {
  return existsSync(file) ? parseEnv(readFileSync(file, "utf8")) : {};
}

export function loadServiceFile(name: ServiceName, file: string) {
  applyServiceEnv(name, process.env, readCheckout(file));
}

export async function runStartService(name: string | undefined, development = false) {
  if (!isService(name)) throw new Error("Expected web, api, relay or docs");
  const file = resolve(import.meta.dirname, "../../.env");
  loadServiceFile(name, file);

  const { env } = process;
  env.NODE_ENV = development ? "development" : "production";
  if (name === "relay") {
    const entry = development ? "src/index.ts" : "dist/index.mjs";
    await import(new URL(`../../apps/relay/${entry}`, import.meta.url).href);
    return;
  }
  const { host, port } = name === "docs" ? docsListener(env) : serviceListener(name, env);
  env.NITRO_HOST = host;
  env.NITRO_PORT = String(port);
  await import(new URL(`../../apps/${name}/.output/server/index.mjs`, import.meta.url).href);
}

if (import.meta.main) {
  await runStartService(process.argv[2], process.argv[3] === "--dev");
}
