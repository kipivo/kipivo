import { createFileRoute } from "@tanstack/react-router";
import { Account } from "../features/account/account.tsx";

export const Route = createFileRoute("/")({ component: Account });
