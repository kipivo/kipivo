import { z } from "zod";
import { id, prompt } from "./run";

const slug = z
  .string()
  .max(200)
  .regex(/^[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)*$/u);
export function projectSlug(name: string) {
  return (
    name
      .normalize("NFKC")
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu)
      ?.join("-") ?? ""
  );
}

export const promptLink = z
  .strictObject({
    project: z.union([id, slug]),
    workspace: id.optional(),
    text: prompt.refine((text) => !text.includes("\0")),
  })
  .refine(({ project, workspace }) => id.safeParse(project).success || !!workspace);

export type PromptLink = z.infer<typeof promptLink>;
