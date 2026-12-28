// One value per intent, retained across response recovery. WebView origins
// need not expose randomUUID, but secure random bytes are always required.
export function requestId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}
