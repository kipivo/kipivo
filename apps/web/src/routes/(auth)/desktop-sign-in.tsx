import { createFileRoute } from "@tanstack/react-router";
import { authorization, NativeSignIn, NativeSignInError } from "../../native-sign-in";

export const Route = createFileRoute("/(auth)/desktop-sign-in")({
  validateSearch: authorization,
  component: () => <NativeSignIn client="desktop" search={Route.useSearch()} />,
  errorComponent: () => <NativeSignInError client="desktop" />,
});
