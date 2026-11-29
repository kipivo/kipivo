import { z } from "zod";
import { fileIds } from "./files";
import { id, label } from "./run";

export const mcpTransport = z.enum(["streamable_http", "sse"]);
export const mcpAvailability = z.enum(["all_workspaces", "selected"]);
const mcpCredential = z
  .string()
  .min(1)
  .max(4096)
  .regex(/^[\x20-\x7e]+$/);
const mcpFields = z.strictObject({
  name: label,
  endpointUrl: z.url().max(2048),
  transport: mcpTransport,
  availability: mcpAvailability,
  workspaceIds: fileIds,
});
export const mcpServer = mcpFields.extend({
  id,
  hasHeaders: z.boolean(),
  provider: z.literal("github").optional(),
});
export const saveMcpServer = mcpFields
  .extend({
    id: id.optional(),
    headers: z
      .strictObject({
        Authorization: mcpCredential.optional(),
        "X-API-Key": mcpCredential.optional(),
      })
      .nullable()
      .optional(),
  })
  .refine((input) => (input.availability === "selected") === input.workspaceIds.length > 0, {
    message: "Select one or more workspaces or make the server visible to all workspaces",
  });
export const mcpTool = z.strictObject({ name: z.string(), description: z.string() });

export const mcpCall = z.strictObject({
  serverId: id,
  tool: z.string().regex(/^[a-zA-Z0-9_.-]{1,128}$/),
  params: z.string().max(2500),
});

export const connectProvider = z.strictObject({
  workspaceId: id,
  provider: z.literal("github"),
  accountLabel: label,
  token: z
    .string()
    .min(1)
    .max(512)
    .regex(/^[A-Za-z0-9_]+$/),
});
