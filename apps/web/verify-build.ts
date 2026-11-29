import { join } from "node:path";
import { verifyClientCss } from "../../scripts/verify-client-css";
import { serveWeb } from "./serve";

const clientDirectory = join(import.meta.dir, "dist/client");
await verifyClientCss(clientDirectory);

const server = serveWeb("127.0.0.1", 0);
try {
  for (const asset of new Bun.Glob("assets/*").scanSync(clientDirectory)) {
    const response = await fetch(new URL(`/${asset}`, server.url));
    const contentType = Bun.file(join(clientDirectory, asset)).type;
    if (response.status !== 200 || response.headers.get("content-type") !== contentType) {
      throw new Error(
        `Cannot serve ${asset}: HTTP ${response.status}, ${response.headers.get("content-type")}`,
      );
    }
    await response.body?.cancel();
  }
} finally {
  await server.stop(true);
}
