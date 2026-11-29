import { createFileRoute } from "@tanstack/react-router";
import { authorization, NativeSignIn, NativeSignInError } from "../../native-sign-in";

export const Route = createFileRoute("/(auth)/mobile-sign-in")({
  validateSearch: authorization,
  component: () => <NativeSignIn client="mobile" search={Route.useSearch()} />,
  errorComponent: () => <NativeSignInError client="mobile" />,
});
