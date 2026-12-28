import { createFileRoute } from "@tanstack/react-router";
import { readVersion } from "../server/version.server.js";

export const Route = createFileRoute("/version")({
  server: { handlers: { GET: () => readVersion() } },
});
