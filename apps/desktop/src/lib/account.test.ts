import assert from "node:assert/strict";
import { test, vi } from "vitest";

test("the bundled account adapter starts on a non-HTTP WebView origin", async () => {
  // The browser singleton would infer the tauri: origin and fail before React mounts.
  const calls: string[] = [];
  let endpoint: string | undefined;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    endpoint = new Request(input).url;
    return Response.json({
      user: { id: "user-a", name: "Ada", email: "ada@example.test" },
    });
  });
  vi.stubGlobal("isTauri", true);
  vi.stubGlobal("window", {
    location: { origin: "tauri://localhost" },
    __KIPIVO_WEB_ORIGIN__: "https://app.example.test",
    __TAURI_INTERNALS__: {
      async invoke(command: string) {
        calls.push(command);
        return "example";
      },
    },
  });
  const { desktopAccount } = await import("./account.js");
  assert.equal((await desktopAccount.status()).state, "signedIn");
  assert.equal(endpoint, "https://app.example.test/api/auth/get-session");
  assert.deepEqual(calls, ["load_token"]);
});
