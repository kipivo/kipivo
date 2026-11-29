import { expect, test } from "bun:test";
import { callbackUrl, encodeBase64Url, readCallback } from "../src/pkce";

const code = "A".repeat(43);
const state = "B".repeat(43);
const query = `code=${code}&state=${state}`;

test("encodes 32 random bytes with unpadded base64url", () => {
  const bytes = Uint8Array.from({ length: 32 }, (_, index) => index + 224);
  expect(encodeBase64Url(bytes)).toEqual("4OHi4-Tl5ufo6err7O3u7_Dx8vP09fb3-Pn6-_z9_v8");
});

test("accepts only the mobile callback, the expected state and one code", () => {
  expect(readCallback(`${callbackUrl}?${query}`, state)).toBe(code);
  expect(readCallback(`${callbackUrl}?state=${state}&code=${code}`, state)).toBe(code);
  for (const url of [
    `kipivo://auth/callback?${query}`,
    `kipivo-mobile://user@auth/callback?${query}`,
    `kipivo-mobile://auth:123/callback?${query}`,
    `kipivo-mobile://auth/callback/?${query}`,
    `${callbackUrl}?${query}&extra=value`,
    `${callbackUrl}?${query}&state=${state}`,
    `${callbackUrl}?${query}#fragment`,
    `${callbackUrl}?${query}&`,
    `${callbackUrl}?code=${code}&code=${code}`,
    `${callbackUrl}?code=bad&state=${state}`,
    `${callbackUrl}?code=${code}&state=${code}`,
  ])
    expect(readCallback(url, state)).toBeUndefined();
});
