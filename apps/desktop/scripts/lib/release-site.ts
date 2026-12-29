import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { isLoopbackHost, serviceAddress } from "@kipivo/config/services";

type SiteOptions = { file?: string | URL; env?: NodeJS.ProcessEnv };

const workspaceEnv = new URL("../../../../.env", import.meta.url);

function readFileSettings(file: string | URL) {
  try {
    return parseEnv(readFileSync(file, "utf8"));
  } catch (error) {
    if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error;
    return {};
  }
}

export function developmentEnv({ file = workspaceEnv, env = process.env }: SiteOptions = {}) {
  const { APP_URL, BETTER_AUTH_URL, WEB_PORT, WEB_SEARCH_ENABLED } = readFileSettings(file);
  const { origin } = serviceAddress("web", {
    APP_URL: env.APP_URL ?? APP_URL,
    BETTER_AUTH_URL: env.BETTER_AUTH_URL ?? BETTER_AUTH_URL,
    WEB_PORT: env.WEB_PORT ?? WEB_PORT,
  });
  return {
    ...(WEB_SEARCH_ENABLED === undefined ? {} : { WEB_SEARCH_ENABLED }),
    ...env,
    APP_URL: origin,
  };
}

// Read one public setting without loading database or API credentials into the build.
export function readReleaseSite({ file = workspaceEnv, env = process.env }: SiteOptions = {}) {
  if (env.APP_URL !== undefined && !serviceAddress("web", { APP_URL: env.APP_URL }).local) {
    return releaseOrigin(env.APP_URL);
  }
  const value = readFileSettings(file).APP_URL;
  // Bun also passes the checkout's dotenv values through the environment.
  // A local development site must never become the packaged login destination.
  if (env.APP_URL !== undefined && env.APP_URL !== value) return releaseOrigin(env.APP_URL);
  if (value !== undefined && serviceAddress("web", { APP_URL: value }).local)
    return releaseOrigin();
  return releaseOrigin(value);
}

export const DEFAULT_RELEASE_ORIGIN = "https://kipivo.com";

export function releaseOrigin(value = DEFAULT_RELEASE_ORIGIN) {
  // Restrict the input before URL normalization and before interpolating it in -ldflags.
  if (typeof value === "string" && /^https:\/\/(?:[a-z0-9.-]+|\[::1\])(?::\d+)?\/?$/i.test(value)) {
    const url = URL.parse(value);
    if (url && url.port !== "0" && url.hostname.length <= 253) {
      const label = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
      if (
        !isLoopbackHost(url.hostname) &&
        url.hostname.split(".").every((part) => label.test(part))
      ) {
        return url.origin;
      }
    }
  }
  throw new Error("APP_URL must be an HTTPS origin without credentials, path, query or fragment.");
}
