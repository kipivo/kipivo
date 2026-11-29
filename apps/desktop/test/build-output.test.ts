import { test } from "bun:test";
import { join } from "node:path";
import { verifyClientCss } from "../../../scripts/verify-client-css";
import config from "../src-tauri/tauri.conf.json";

test("Desktop output contains production CSS", async () => {
  await verifyClientCss(join(import.meta.dir, "../src-tauri", config.build.frontendDist));
});
