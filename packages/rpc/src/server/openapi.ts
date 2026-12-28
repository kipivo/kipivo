import { contract } from "@kipivo/contract/api";
import { OpenAPIGenerator } from "@orpc/openapi";
import { COMMON_ERROR_STATUSES } from "@orpc/server";
import { ZodToJsonSchemaConverter } from "@orpc/zod";
import { restPrefix } from "../paths.js";

export const apiErrorStatuses = {
  ...COMMON_ERROR_STATUSES,
  SESSION_REVOCATION_FAILED: 503,
  INVALID_PASSWORD: 403,
} as const;

const generator = new OpenAPIGenerator({
  converters: [new ZodToJsonSchemaConverter()],
});

export function generateOpenApiSpec(baseURL: string) {
  const origin = baseURL.replace(/\/+$/, "");
  return generator.generate(contract, {
    version: "3.1.0",
    errorStatuses: apiErrorStatuses,
    base: {
      info: {
        title: "Kipivo API",
        version: "0.2.0",
        description:
          "Kipivo account, synced user preferences, session management, and WebSocket relay API.",
      },
      servers: [{ url: `${origin}${restPrefix}` }],
      components: {
        securitySchemes: {
          sessionCookie: {
            type: "apiKey",
            in: "cookie",
            name: "kipivo.session_token",
            description: "Better Auth HttpOnly browser session cookie.",
          },
        },
      },
    },
  });
}
