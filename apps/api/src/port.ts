import { createEnv, definePreset, z } from "@voidmix/env";

export const API_PORT = 3001;

// Nitro reads listener overrides after evaluating the Bun server entry.
const port = z.literal(String(API_PORT));
export const listenerEnv = definePreset({
  id: "listener",
  server: {
    PORT: port.default(String(API_PORT)).transform(Number),
    NITRO_PORT: port.optional(),
    NITRO_UNIX_SOCKET: z.never().optional(),
  },
});

export const envs = () => createEnv(listenerEnv);
