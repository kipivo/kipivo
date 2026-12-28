import "./private-env.js";
import { randomBytes } from "node:crypto";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  apiDevDefaults,
  applyServiceEnv,
  docsListener,
  loadApiEnv,
  readApiSettings,
  readRelaySecret,
  readWebSettings,
  type ServiceName,
  serviceKeys,
  servicePresets,
} from "@kipivo/config/env";
import { ServiceSettingError, serviceListener } from "@kipivo/config/services";
import { loadEnv } from "vite";
import { isService, readCheckout } from "./start.js";

const checkout = resolve(import.meta.dirname, "../..");

interface DiagnosticOptions {
  root?: string;
  service?: string;
  production?: boolean;
  env?: NodeJS.ProcessEnv;
}

interface ServiceInputs {
  env: NodeJS.ProcessEnv;
  files: { file: string; values: NodeJS.ProcessEnv }[];
  development: NodeJS.ProcessEnv;
  production: boolean;
  service?: ServiceName;
}

type FieldStatus =
  | "configured"
  | "default"
  | "legacy"
  | "temporary"
  | "missing"
  | "unset"
  | ServiceSettingError["reason"];
type Field = { key: string; status: FieldStatus; source: string | null; overridden: boolean };

// Only field names, source labels and fixed status strings may leave this module.
function checkService(
  name: ServiceName,
  { env, files, development, production, service }: ServiceInputs,
) {
  const raw = { ...env };
  const origins = new Map<string, string>();
  const keys = serviceKeys(name);
  for (const { file, values } of files) {
    if (name === "relay" && file !== ".env") continue;
    for (const key of keys)
      if (values[key] !== undefined && !origins.has(key)) origins.set(key, file);
    if (name === "relay") applyServiceEnv(name, raw, values);
  }
  if (name !== "relay") applyServiceEnv(name, raw, development);
  const temporary = name === "api" && !production && !raw.DATABASE_URL;
  const issues: string[] = [];
  const aliases: Record<string, string> = {
    APP_URL: "BETTER_AUTH_URL",
    API_URL: "API_UPSTREAM_URL",
    CREDENTIALS_KEY: "KIPIVO_CREDENTIALS_KEY",
  };
  const fields: Field[] = [];
  const schemas = new Map(Object.entries(servicePresets[name].server));
  const runtimeKeys =
    name === "relay" ? ["PORT", "HOST"] : ["PORT", "HOST", "NITRO_PORT", "NITRO_HOST"];
  for (const key of [...keys, ...runtimeKeys.filter((k) => env[k] !== undefined)]) {
    const schema = schemas.get(key);
    const alias = aliases[key];
    const value = raw[key];
    const overridden = env[key] !== undefined && origins.has(key);
    let source = env[key] !== undefined ? "environment" : origins.get(key);
    let status: FieldStatus = "configured";
    const empty = value === undefined || !value.trim();
    if (value === undefined && alias && raw[alias] && schema) {
      source = alias;
      status = schema.safeParse(raw[alias]).success ? "legacy" : "invalid";
      if (status === "invalid") issues.push(alias + " invalid");
    } else if (temporary && !value && key === "DATABASE_URL") {
      status = "temporary";
    } else if (
      temporary &&
      value === undefined &&
      ["BETTER_AUTH_SECRET", "CREDENTIALS_KEY"].includes(key)
    ) {
      status = "temporary";
    } else if (name === "api" && !production && value === undefined && key === "APP_URL") {
      status = "default";
    } else if (schema && !schema.safeParse(empty ? undefined : value).success) {
      status = empty ? "missing" : "invalid";
      issues.push(key + " " + status);
    } else if (empty) {
      status =
        schema?.safeParse(undefined).data !== undefined || key.endsWith("_PORT")
          ? "default"
          : "unset";
    }
    fields.push({ key, status, source: source ?? null, overridden });
  }
  function validate(group: string, check: () => unknown) {
    try {
      check();
    } catch (error) {
      // Parser messages may contain rejected data. Only emit the preset's known field names.
      if (!(error instanceof ServiceSettingError)) {
        if (!issues.length) issues.push(group + " invalid");
        return;
      }
      const affected = fields.filter(({ key }) => error.fields.includes(key));
      if (!affected.length) {
        issues.push(group + " invalid");
        return;
      }
      const issue = affected.map(({ key }) => key).join(" + ") + " " + error.reason;
      if (!issues.includes(issue)) issues.push(issue);
      for (const field of affected) {
        if (
          field.status !== "missing" &&
          (field.status !== "unset" || error.reason !== "conflict")
        ) {
          field.status = error.reason;
        }
      }
    }
  }
  validate("listener", () => (name === "docs" ? docsListener(raw) : serviceListener(name, raw)));
  if (name === "api") {
    validate("API configuration", () => {
      if (!production) apiDevDefaults(raw);
      if (temporary) readApiSettings(raw, () => randomBytes(32).toString("base64url"));
      else loadApiEnv(raw);
    });
  } else if (name === "web") validate("Web proxy", () => readWebSettings(raw));
  else if (name === "relay") {
    validate("Relay", () => readRelaySecret(raw));
    if (production && service === "relay" && !raw.RELAY_TICKET_SECRET?.trim()) {
      const ticket = fields.find(({ key }) => key === "RELAY_TICKET_SECRET");
      if (ticket) ticket.status = "missing";
      issues.push("RELAY_TICKET_SECRET missing");
    }
  }
  return { name, fields, issues, ok: issues.length === 0 };
}

export function diagnoseEnv({
  root = checkout,
  service,
  production = false,
  env = process.env,
}: DiagnosticOptions = {}) {
  if (service !== undefined && !isService(service)) {
    throw new Error("Expected api, web, docs or relay");
  }
  // Highest priority first. Production containers receive their configuration from the platform.
  const files = (
    production
      ? []
      : service === "relay"
        ? [".env"]
        : [".env.development.local", ".env.development", ".env.local", ".env"]
  ).map((file) => ({
    file,
    values: readCheckout(resolve(root, file)),
  }));
  const names = service ? [service] : Object.keys(servicePresets).filter(isService);
  const development =
    production || service === "relay"
      ? {}
      : loadEnv("development", root, names.flatMap(serviceKeys));
  const services = names.map((name) =>
    checkService(name, { env, files, development, production, service }),
  );
  return {
    ok: services.every((item) => item.ok),
    mode: production ? "production" : "development",
    services,
  };
}

export function formatEnv(report: ReturnType<typeof diagnoseEnv>) {
  const lines = ["Service environment (" + report.mode + ")"];
  for (const service of report.services) {
    lines.push("", service.name + (service.ok ? "  OK" : "  FAIL"));
    for (const field of service.fields) {
      if (field.status === "unset" && !field.overridden) continue;
      lines.push(
        "  " +
          field.key.padEnd(28) +
          field.status +
          (field.source ? "  " + field.source : "") +
          (field.overridden ? " (overrides file)" : ""),
      );
    }
    for (const issue of service.issues) lines.push("  ! " + issue);
  }
  return lines.join("\n");
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      service: { type: "string" },
      production: { type: "boolean" },
      json: { type: "boolean" },
    },
  });
  try {
    const report = diagnoseEnv(values);
    console.log(values.json ? JSON.stringify(report, null, 2) : formatEnv(report));
    if (!report.ok) process.exitCode = 1;
  } catch {
    console.error(
      "Unable to inspect service configuration. Check the service name and file access.",
    );
    process.exitCode = 1;
  }
}
