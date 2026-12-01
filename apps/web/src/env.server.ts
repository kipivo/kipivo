import { createServerOnlyFn } from "@tanstack/react-start";
import { readWebEnv } from "./env";

export const getServerEnv = createServerOnlyFn(() => readWebEnv(process.env));
