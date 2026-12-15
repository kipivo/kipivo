import { ClientOnly, createFileRoute } from "@tanstack/react-router";
import { WebAuthView } from "../../../features/auth";

export const Route = createFileRoute("/(app)/_layout/login")({
  component: LoginPage,
});

function LoginPage() {
  return (
    <ClientOnly fallback={<p className="text-sm text-secondary">正在加载登录页…</p>}>
      <WebAuthView />
    </ClientOnly>
  );
}
