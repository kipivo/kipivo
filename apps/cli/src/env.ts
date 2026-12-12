import path from "node:path";
import { createEnv, defineEnv, env, z } from "@voidmix/env";

const serviceUrl = env
  .url({ protocol: /^https?$/ })
  .refine((value) => {
    const url = URL.parse(value);
    return (
      url !== null &&
      /^https?:\/\//i.test(value) &&
      !url.username &&
      !url.password &&
      !/[?#]/.test(value)
    );
  })
  .transform((value) => value.replace(/\/+$/, ""));

// Resolve flags before validation. An explicit URL replaces its environment default.
export function loadLoginEnv(options: { webOrigin?: string; apiUrl?: string }) {
  return createEnv({
    server: {
      KIPIVO_WEB_ORIGIN: serviceUrl.default("https://kipivo.com"),
      KIPIVO_API_URL: serviceUrl.default("https://api.kipivo.com"),
    },
    runtimeEnv: {
      ...(options.webOrigin !== undefined ? { KIPIVO_WEB_ORIGIN: options.webOrigin } : {}),
      ...(options.apiUrl !== undefined ? { KIPIVO_API_URL: options.apiUrl } : {}),
    },
  });
}

export function runnerBinaryFromEnv() {
  return defineEnv({ server: { KIPIVO_RUNNER_BIN: z.string().trim().optional() } })
    .KIPIVO_RUNNER_BIN;
}

export function stateDirectoryFromEnv() {
  return defineEnv({
    server: {
      KIPIVO_STATE_DIR: z
        .string()
        .trim()
        .refine(path.isAbsolute, "Use an absolute path")
        .optional(),
    },
  }).KIPIVO_STATE_DIR;
}
