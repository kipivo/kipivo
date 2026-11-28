import { z } from "zod";
import { id } from "./run";

export const pushPlatform = z.enum(["ios", "android"]);
export type PushPlatform = z.infer<typeof pushPlatform>;
export const expoPushToken = z
  .string()
  .max(300)
  .regex(/^(?:Expo|Exponent)PushToken\[[\w-]+\]$/);
export const runPushChannel = "run-updates";
export const runPushData = z.object({ task_id: id, run_id: id });
