import { defineEnv, type RuntimeEnv } from "@kipivo/env";
import { z } from "zod";

const apiTarget = z.string().default("http://127.0.0.1:3000");
const proxySchema = z.object({ KIPIVO_WEB_API_TARGET: apiTarget });
const schema = proxySchema.extend({
  KIPIVO_PUBLIC_URL: z.string().optional(),
  BETTER_AUTH_URL: z.string().optional(),
  KIPIVO_DOCS_URL: z.string().optional(),
  KIPIVO_ANDROID_APK_URL: z.string().optional(),
});

export function readWebApiTarget(runtimeEnv: RuntimeEnv) {
  return defineEnv({ schema: proxySchema, runtimeEnv }).KIPIVO_WEB_API_TARGET;
}

export function readWebEnv(runtimeEnv: RuntimeEnv) {
  return defineEnv({ schema, runtimeEnv });
}
