import { maxSkillInstructions, skillFields, type RpcInput } from "@kipivo/protocol";
import { ORPCError } from "@orpc/server";
import { isMap, parseDocument } from "yaml";
import { requireWorkspaceAccess } from "../access";
import {
  integrationFetch,
  integrationUrl,
  IntegrationResponseTooLarge,
  type IntegrationTransport,
} from "../integrations/network";
import { createSkill } from "./memory";
import type { BotServices } from "./records";

const invalidSource = () =>
  new ORPCError("SKILL_SOURCE_INVALID", { data: { code: "skill_source_invalid" } });
const tooLarge = () => new ORPCError("SKILL_TOO_LARGE", { data: { code: "skill_too_large" } });

function skillEndpoint(source: string) {
  const shorthand = /^([a-z\d](?:[a-z\d-]{0,38}))\/([\w.-]{1,100})(?:\/(.+))?$/i.exec(source);
  if (shorthand?.[1] && shorthand[2]) {
    const owner = shorthand[1];
    const repo = shorthand[2];
    const path = shorthand[3] ?? "SKILL.md";
    const segments = path.split("/");
    if (
      repo === "." ||
      repo === ".." ||
      segments.at(-1) !== "SKILL.md" ||
      segments.some((segment) => !/^[\w.-]+$/.test(segment) || segment === "." || segment === "..")
    )
      throw invalidSource();
    return {
      endpoint: new URL(`https://raw.githubusercontent.com/${owner}/${repo}/HEAD/${path}`),
      fallback: repo,
    };
  }
  try {
    const endpoint = integrationUrl(source);
    const segments = endpoint.pathname.split("/");
    if (decodeURIComponent(segments.at(-1) ?? "") !== "SKILL.md") throw invalidSource();
    const parent = decodeURIComponent(segments.at(-2) ?? "");
    return { endpoint, fallback: parent || "SKILL" };
  } catch {
    throw invalidSource();
  }
}

function parseSkill(markdown: string, fallback: string) {
  for (const character of markdown) {
    if (character.charCodeAt(0) < 0x20 && !"\t\n\r".includes(character)) throw invalidSource();
  }
  const lines = markdown.replaceAll("\r\n", "\n").split("\n");
  if (lines[0]?.trimEnd() !== "---") return { name: fallback, instructions: lines.join("\n") };
  const end = lines.findIndex((line, index) => index > 0 && /^(?:---|\.\.\.)\s*$/.test(line));
  if (end < 0) return { name: fallback, instructions: lines.join("\n") };
  const metadata = parseDocument(lines.slice(1, end).join("\n"), { schema: "failsafe" });
  const map = metadata.contents;
  if (metadata.errors.length || !isMap(map)) throw invalidSource();
  const read = (key: string) => {
    const value: unknown = map.get(key);
    return typeof value === "string" ? value.trim() || undefined : undefined;
  };
  return {
    name: read("name") ?? fallback,
    description: read("description"),
    instructions: lines.slice(end + 1).join("\n"),
  };
}

export async function importSkill(
  services: BotServices,
  userId: string,
  { workspaceId, source }: RpcInput["skills"]["import"],
  transport?: IntegrationTransport,
) {
  await requireWorkspaceAccess(services.db, userId, workspaceId, "maintainer");
  const { endpoint, fallback } = skillEndpoint(source);
  let markdown: string;
  try {
    const fetch = integrationFetch(endpoint, AbortSignal.timeout(8_000), false, {
      ...transport,
      maxResponseBytes: maxSkillInstructions,
    });
    const response = await fetch(endpoint, { headers: { accept: "text/markdown, text/plain" } });
    const mediaType = response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
    if (
      !response.ok ||
      (mediaType &&
        !["text/plain", "text/markdown", "text/x-markdown", "application/octet-stream"].includes(
          mediaType,
        ))
    ) {
      await response.body?.cancel();
      throw new Error("Unsupported Skill response");
    }
    markdown = new TextDecoder("utf-8", { fatal: true }).decode(await response.arrayBuffer());
  } catch (error) {
    if (error instanceof IntegrationResponseTooLarge) throw tooLarge();
    throw new ORPCError("SKILL_FETCH_FAILED", { data: { code: "skill_fetch_failed" } });
  }
  const fields = skillFields.safeParse({ workspaceId, ...parseSkill(markdown, fallback) });
  if (!fields.success) throw invalidSource();
  try {
    return await createSkill(services, userId, fields.data);
  } catch (error) {
    if (error instanceof ORPCError && error.code === "CONFLICT") {
      throw new ORPCError("SKILL_NAME_CONFLICT", { data: { code: "skill_name_conflict" } });
    }
    throw error;
  }
}
