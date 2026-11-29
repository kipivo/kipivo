export const callbackUrl = "kipivo-mobile://auth/callback";
const nonce = /^[A-Za-z0-9_-]{43}$/;
const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

export function encodeBase64Url(bytes: Uint8Array) {
  let result = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i]!;
    const b = bytes[i + 1] ?? 0;
    const c = bytes[i + 2] ?? 0;
    result += alphabet[a >> 2]! + alphabet[((a & 3) << 4) | (b >> 4)]!;
    if (i + 1 < bytes.length) result += alphabet[((b & 15) << 2) | (c >> 6)]!;
    if (i + 2 < bytes.length) result += alphabet[c & 63]!;
  }
  return result;
}

export function readCallback(url: string, expectedState: string) {
  const prefix = `${callbackUrl}?`;
  if (!url.startsWith(prefix)) return;
  const params = url.slice(prefix.length).split("&");
  if (params.length !== 2) return;
  const code = params.find((param) => param.startsWith("code="))?.slice(5);
  const state = params.find((param) => param.startsWith("state="))?.slice(6);
  if (code?.length === 43 && nonce.test(code) && state === expectedState && nonce.test(state))
    return code;
}
