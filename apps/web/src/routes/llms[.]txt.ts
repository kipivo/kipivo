import { createFileRoute } from "@tanstack/react-router";
import { serveLlmsTxt } from "../features/llms/llms.js";

export const Route = createFileRoute("/llms.txt")({
  server: {
    handlers: {
      GET: ({ request }) => serveLlmsTxt(request),
      HEAD: ({ request }) => serveLlmsTxt(request),
    },
  },
});
