import { readFile } from "node:fs/promises";
import { expect, test } from "vitest";
import { fixedPort } from "./vite-port";

test.each([5173, 3001])("locks Vite dev and preview to %i", (port) => {
  const plugin = fixedPort(port);
  const listener = { port, strictPort: true };
  expect(plugin.config({})).toEqual({ server: listener, preview: listener });
  expect(plugin.config({ server: { port } }).server).toEqual(listener);
  expect(() => plugin.config({ server: { port: port + 1 } })).toThrow(String(port));
  expect(() => plugin.config({ preview: { port: 0 } })).toThrow(String(port));
});

test("MyGo opens the fixed web origin", async () => {
  const config = await readFile(new URL("../apps/desktop/mygo.json", import.meta.url), "utf8");
  expect(JSON.parse(config).devUrl).toBe("http://127.0.0.1:5173");
});
