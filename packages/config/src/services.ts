// Keep URL resolution independent of the process and of any particular env file loader.
const services = {
  web: { key: "APP_URL", legacy: "BETTER_AUTH_URL", port: "WEB_PORT", fallback: 3100 },
  api: { key: "API_URL", legacy: "API_UPSTREAM_URL", port: "API_PORT", fallback: 3101 },
  relay: { key: "RELAY_URL", legacy: undefined, port: "RELAY_PORT", fallback: 3102 },
} as const;

type Service = keyof typeof services;
type Environment = Readonly<Record<string, string | undefined>>;

// Diagnostics consume field names and reasons only. Never attach the rejected value.
export class ServiceSettingError extends Error {
  readonly fields: readonly string[];
  readonly reason: "invalid" | "conflict" | "incomplete";

  constructor(
    message: string,
    fields: readonly string[],
    reason: ServiceSettingError["reason"] = "invalid",
  ) {
    super(message);
    this.fields = fields;
    this.reason = reason;
  }
}

export function isLoopbackHost(host: string) {
  return host === "localhost" || host === "127.0.0.1" || host === "[::1]";
}

function checkedPort(name: Service | "docs", value: string, key: string) {
  if (!/^[1-9]\d{0,4}$/.test(value) || Number(value) > 65535) {
    throw new ServiceSettingError(`Invalid ${name} port. Use a number between 1 and 65535.`, [key]);
  }
  return Number(value);
}

export function listenerPort(name: Service | "docs", env: Environment, fallback: number) {
  if (env.PORT !== undefined) return checkedPort(name, env.PORT, "PORT");
  if (name !== "relay" && env.NITRO_PORT !== undefined)
    return checkedPort(name, env.NITRO_PORT, "NITRO_PORT");
  return fallback;
}

function parseOrigin(name: Service, value: string, field: string) {
  const url = URL.parse(value);
  const secure = name === "relay" ? "wss:" : "https:";
  const plain = name === "relay" ? "ws:" : "http:";
  // Reject hidden paths, credentials and IPv4 shorthand before trusting a normalized URL.
  const raw = /^[a-z]+:\/\/(\[[a-f\d:.]+\]|[^:/?#@\\%\s]+)(?::\d{1,5})?\/?$/i.exec(value);
  if (
    !url ||
    !raw ||
    /\p{Cc}/u.test(value) ||
    (/^\d+\.\d+\.\d+\.\d+$/.test(url.hostname) && raw[1] !== url.hostname) ||
    url.port === "0" ||
    !url.hostname ||
    (url.protocol !== secure &&
      (url.protocol !== plain || (name !== "api" && !isLoopbackHost(url.hostname))))
  ) {
    throw new ServiceSettingError(
      `Invalid ${services[name].key}. Expected a service origin without credentials, path, query or fragment.`,
      [field],
    );
  }
  return url;
}

export function serviceAddress(name: Service, env: Environment) {
  const { key, legacy, port, fallback } = services[name];
  const previous = legacy && env[legacy];
  const value = env[key] ?? (previous || undefined);
  if (value == null || (name === "relay" && value.trim() === "")) {
    const localPort = checkedPort(name, env[port] ?? String(fallback), port);
    const host = "127.0.0.1";
    const scheme = name === "relay" ? "ws" : "http";
    return { origin: `${scheme}://${host}:${localPort}`, host, port: localPort, local: true };
  }
  const url = parseOrigin(name, value, env[key] === undefined && legacy ? legacy : key);
  if (
    previous &&
    env[key] !== undefined &&
    parseOrigin(name, previous, legacy).origin !== url.origin
  ) {
    throw new ServiceSettingError(
      `${key} conflicts with ${legacy}. Keep only ${key} after migration.`,
      [key, legacy],
      "conflict",
    );
  }
  // Public HTTPS and private upstream addresses may terminate at a different proxy.
  const local = isLoopbackHost(url.hostname);
  const defaultPort = url.protocol === "https:" || url.protocol === "wss:" ? 443 : 80;
  return {
    origin: url.origin,
    local,
    host: local && url.hostname === "[::1]" ? "::1" : "127.0.0.1",
    port: local
      ? Number(url.port || defaultPort)
      : checkedPort(name, env[port] ?? String(fallback), port),
  };
}

export function serviceListener(name: Service, env: Environment) {
  const address = serviceAddress(name, env);
  const host = (name === "relay" ? undefined : env.NITRO_HOST) ?? env.HOST;
  return {
    host: host?.trim() || address.host,
    port: listenerPort(name, env, address.port),
  };
}
