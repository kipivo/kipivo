import { createFileRoute } from "@tanstack/react-router";
import { redirectToLlmsTxt } from "../features/llms/llms.js";

export const Route = createFileRoute("/llm.txt")({
  server: {
    handlers: {
      GET: ({ request }) => redirectToLlmsTxt(request),
      HEAD: ({ request }) => redirectToLlmsTxt(request),
    },
  },
});
