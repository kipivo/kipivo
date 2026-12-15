import { createEnv, definePreset, z } from "@voidmix/env";

export const API_HOST = "127.0.0.1";
export const API_PORT = 3001;

// Nitro reads listener overrides after evaluating the Bun server entry.
const host = z.enum(["127.0.0.1", "localhost", "::1", "0.0.0.0", "::"]);
const port = z.literal(String(API_PORT));
export const listenerEnv = definePreset({
  id: "listener",
  server: {
    HOST: host.default(API_HOST),
    PORT: port.default(String(API_PORT)).transform(Number),
    NITRO_PORT: port.optional(),
    NITRO_UNIX_SOCKET: z.never().optional(),
  },
});

export const envs = () => createEnv(listenerEnv);
