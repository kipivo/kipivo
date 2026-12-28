import { createDrizzleConfig } from "@voidmix/drizzle/kit";

const config = createDrizzleConfig({
  dialect: "postgresql",
  schema: "./src/schema.ts",
  out: "./drizzle",
});

// Generation and snapshot validation run offline. Only the migrator receives credentials.
export default { ...config, dbCredentials: undefined };
