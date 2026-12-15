import { loadApiEnv } from "./env";

// Only the running server imports this snapshot. Vite imports the preset before loading .env.
export const { apiEnv, emailEnv, socialProviders } = loadApiEnv();
