import type { WebSearchInput, WebSearchResponse, WebSearchResult } from "@kipivo/contract/api";
import { webSearchResponse } from "@kipivo/contract/api";
import type { Database } from "@kipivo/db";
import { getProviderCredentialSecret, markProviderCredentialUsed } from "@kipivo/db/credentials";
import { api, requireSession } from "./base.js";

const deepSeekSearchURL = "https://api.deepseek.com/v1/tools/search";
const maxResponseBytes = 512 << 10;
const searchTimeoutMs = 15_000;

export type WebSearchErrorCode =
  | "NOT_CONFIGURED"
  | "RATE_LIMITED"
  | "UPSTREAM"
  | "INVALID_RESPONSE";

export class WebSearchError extends Error {
  readonly code: WebSearchErrorCode;

  constructor(code: WebSearchErrorCode) {
    super(code);
    this.name = "WebSearchError";
    this.code = code;
  }
}

export interface WebSearchDependencies {
  db: Database;
  userId: string;
  credentialEncryptionKey: string;
}

async function readBoundedResponse(response: Response): Promise<string> {
  if (!response.body) throw new WebSearchError("INVALID_RESPONSE");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > maxResponseBytes) throw new WebSearchError("INVALID_RESPONSE");
      chunks.push(part.value);
    }
  } finally {
    reader.releaseLock();
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(
    Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))),
  );
}

function cleanText(value: unknown, limit: number): string {
  if (typeof value !== "string") return "";
  let cleaned = "";
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    if ((code < 0x20 && code !== 0x0a && code !== 0x09) || code === 0x7f) continue;
    cleaned += character;
  }
  return Array.from(cleaned.replaceAll("\r\n", "\n").replaceAll("\r", "\n"))
    .slice(0, limit)
    .join("");
}

function cleanURL(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 2048) return;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" && url.protocol !== "http:") return;
    if (url.username || url.password) return;
    return url.toString();
  } catch {
    return;
  }
}

function normalizeResult(value: unknown): WebSearchResult | undefined {
  if (!value || typeof value !== "object") return;
  const row = value as Record<string, unknown>;
  const url = cleanURL(row.url);
  if (!url) return;
  const authority =
    typeof row.authority === "number" && Number.isInteger(row.authority)
      ? Math.max(-1, Math.min(4, row.authority))
      : -1;
  return {
    title: cleanText(row.title, 512),
    url,
    snippet: cleanText(row.snippet, 1200),
    summary: cleanText(row.summary, 4000),
    siteName: row.site_name == null ? null : cleanText(row.site_name, 256),
    date: row.date == null ? null : cleanText(row.date, 64),
    authority,
  };
}

function normalizeResponse(raw: unknown): WebSearchResponse {
  if (!raw || typeof raw !== "object") throw new WebSearchError("INVALID_RESPONSE");
  const rows: unknown[] = Array.isArray((raw as Record<string, unknown>).results)
    ? ((raw as Record<string, unknown>).results as unknown[])
    : [];
  const results = rows
    .slice(0, 8)
    .map(normalizeResult)
    .filter((result): result is WebSearchResult => result !== undefined);
  return webSearchResponse.parse({ type: "text", results });
}

export async function searchDeepSeek(
  input: WebSearchInput,
  dependencies: WebSearchDependencies,
): Promise<WebSearchResponse> {
  const key = await getProviderCredentialSecret(dependencies.db, {
    userId: dependencies.userId,
    provider: "deepseek",
    purpose: "web-search",
    encryptionKey: dependencies.credentialEncryptionKey,
  });
  if (!key) throw new WebSearchError("NOT_CONFIGURED");

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), searchTimeoutMs);
  try {
    let response: Response;
    try {
      response = await fetch(deepSeekSearchURL, {
        method: "POST",
        redirect: "error",
        signal: controller.signal,
        headers: {
          accept: "application/json",
          authorization: `Bearer ${key}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          query: input.query,
          count: input.count,
          ori_question: input.originalQuestion,
          need_content: false,
        }),
      });
    } catch {
      throw new WebSearchError("UPSTREAM");
    }
    if (response.status === 429) throw new WebSearchError("RATE_LIMITED");
    if (!response.ok) throw new WebSearchError("UPSTREAM");
    let raw: unknown;
    try {
      raw = JSON.parse(await readBoundedResponse(response));
    } catch (error) {
      if (error instanceof WebSearchError) throw error;
      throw new WebSearchError("INVALID_RESPONSE");
    }
    const result = normalizeResponse(raw);
    await markProviderCredentialUsed(dependencies.db, {
      userId: dependencies.userId,
      provider: "deepseek",
      purpose: "web-search",
    });
    return result;
  } finally {
    clearTimeout(timer);
  }
}

export const webSearchProcedures = {
  search: api.webSearch.search.handler(async ({ context, input, errors }) => {
    const current = await requireSession(context, errors.UNAUTHORIZED);
    if (!context.credentialEncryptionKey) throw errors.SERVICE_UNAVAILABLE();
    try {
      return await searchDeepSeek(input, {
        db: context.db,
        userId: current.user.id,
        credentialEncryptionKey: context.credentialEncryptionKey,
      });
    } catch (error) {
      if (error instanceof WebSearchError && error.code === "RATE_LIMITED") {
        throw errors.TOO_MANY_REQUESTS();
      }
      throw errors.SERVICE_UNAVAILABLE();
    }
  }),
};
