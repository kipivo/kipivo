import { randomBytes, timingSafeEqual } from "node:crypto";
import {
  computeS256Challenge,
  NativeAuthExchangeInputSchema,
  toBase64Url,
  type NativeAuthExchangeInput,
} from "../shared/index.js";

export interface IssuedNativeAuthCode {
  code: string;
  userId: string;
  surface: "desktop" | "mobile" | "cli";
  codeChallenge: string;
  redirectUri: string;
  expiresAtMs: number;
}

export interface NativeAuthCodeStore {
  issue(input: {
    userId: string;
    surface: "desktop" | "mobile" | "cli";
    codeChallenge: string;
    redirectUri: string;
    ttlMs?: number;
  }): Promise<IssuedNativeAuthCode>;
  consume(
    input: NativeAuthExchangeInput,
  ): Promise<{ ok: true; userId: string } | { ok: false; code: string; message: string }>;
}

export async function verifyPkceS256(
  codeVerifier: string,
  expectedCodeChallenge: string,
): Promise<boolean> {
  const actual = await computeS256Challenge(codeVerifier);
  const a = Buffer.from(actual, "utf8");
  const b = Buffer.from(expectedCodeChallenge, "utf8");
  if (a.byteLength !== b.byteLength) return false;
  return timingSafeEqual(a, b);
}

export class InMemoryNativeAuthCodeStore implements NativeAuthCodeStore {
  readonly #codes = new Map<string, IssuedNativeAuthCode>();
  readonly #nowMs: () => number;

  constructor(nowMs: () => number = () => Date.now()) {
    this.#nowMs = nowMs;
  }

  async issue(input: {
    userId: string;
    surface: "desktop" | "mobile" | "cli";
    codeChallenge: string;
    redirectUri: string;
    ttlMs?: number;
  }): Promise<IssuedNativeAuthCode> {
    const code = toBase64Url(randomBytes(24));
    const record: IssuedNativeAuthCode = {
      code,
      userId: input.userId,
      surface: input.surface,
      codeChallenge: input.codeChallenge,
      redirectUri: input.redirectUri,
      expiresAtMs: this.#nowMs() + (input.ttlMs ?? 5 * 60_000),
    };
    this.#codes.set(code, record);
    return record;
  }

  async consume(
    rawInput: NativeAuthExchangeInput,
  ): Promise<{ ok: true; userId: string } | { ok: false; code: string; message: string }> {
    const input = NativeAuthExchangeInputSchema.parse(rawInput);
    const record = this.#codes.get(input.code);
    if (!record) {
      return {
        ok: false,
        code: "INVALID_CODE",
        message: "Authorization code not found or already used",
      };
    }
    // Single-use: always delete on first consumption attempt
    this.#codes.delete(input.code);

    if (record.expiresAtMs < this.#nowMs()) {
      return { ok: false, code: "CODE_EXPIRED", message: "Authorization code has expired" };
    }
    if (record.surface !== input.surface || record.redirectUri !== input.redirectUri) {
      return {
        ok: false,
        code: "REDIRECT_MISMATCH",
        message: "Client surface or redirectUri mismatch",
      };
    }
    const pkceValid = await verifyPkceS256(input.codeVerifier, record.codeChallenge);
    if (!pkceValid) {
      return {
        ok: false,
        code: "PKCE_MISMATCH",
        message: "PKCE code_verifier verification failed",
      };
    }

    return { ok: true, userId: record.userId };
  }
}
