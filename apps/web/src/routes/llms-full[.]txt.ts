import { createFileRoute } from "@tanstack/react-router";
import { serveLlmsFullTxt } from "../features/llms/llms.js";

export const Route = createFileRoute("/llms-full.txt")({
  server: {
    handlers: {
      GET: ({ request }) => serveLlmsFullTxt(request),
      HEAD: ({ request }) => serveLlmsFullTxt(request),
    },
  },
});
