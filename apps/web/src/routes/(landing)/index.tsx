import { createFileRoute } from "@tanstack/react-router";
import { Landing } from "../../features/landing/landing.js";

export const Route = createFileRoute("/(landing)/")({
  component: Landing,
});
