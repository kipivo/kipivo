import { join } from "node:path";
import { verifyClientCss } from "../../scripts/verify-client-css";

await verifyClientCss(join(import.meta.dir, "dist/client"));
