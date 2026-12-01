import { createFileRoute } from "@tanstack/react-router";
import { searchServer } from "../lib/source";

export const Route = createFileRoute("/search.json")({
  server: {
    handlers: {
      GET: () => searchServer.staticGET(),
    },
  },
});
