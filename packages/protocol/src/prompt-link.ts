import { z } from "zod";
import { id, prompt, promptMaxLength } from "./run";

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

export const promptLinkText = z
  .string()
  .max(promptMaxLength)
  .pipe(prompt.refine((text) => !text.includes("\0")));

export const promptLink = z
  .strictObject({
    project: z.union([id, slug]),
    workspace: id.optional(),
    text: promptLinkText,
  })
  .refine(({ project, workspace }) => id.safeParse(project).success || !!workspace);

export const promptLinkReference = z.strictObject({ ref: z.string().regex(/^[A-Za-z0-9_-]{43}$/) });
export const promptLinkTarget = z.union([promptLinkReference, promptLink]);

export type PromptLink = z.infer<typeof promptLink>;
export type PromptLinkTarget = z.infer<typeof promptLinkTarget>;
