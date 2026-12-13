import { createStore } from "zustand/vanilla";
export type AuthMethod = "signin" | "signup" | "magic";
import type { OAuthProvider } from "@kipivo/auth";
import type { AuthErrorKey } from "@kipivo/i18n";

type AuthFlow = {
  method: AuthMethod;
  error: AuthErrorKey | "auth.approvalFailed" | null;
  activeProvider: OAuthProvider | null;
  submitting: boolean;
  approving: boolean;
  redirecting: boolean;
  magicPendingEmail: string | null;
  preview: boolean;
};

// Credentials and magic tokens stay in the form.
export function createAuthFlowStore(method: AuthMethod) {
  const store = createStore<AuthFlow>()(() => ({
    method,
    error: null,
    activeProvider: null,
    submitting: false,
    approving: false,
    redirecting: false,
    magicPendingEmail: null,
    preview: false,
  }));
  const set = store.setState;
  return {
    store,
    changeMethod: (method: AuthMethod) =>
      set({ method, error: null, magicPendingEmail: null, preview: false }),
    verifyMagic: (magicPendingEmail: string, preview: boolean) =>
      set({ method: "magic", magicPendingEmail, preview }),
    setError: (error: AuthFlow["error"]) => set({ error }),
    submit: () => set({ submitting: true, error: null }),
    approve: () => set({ approving: true, error: null }),
    provider: (activeProvider: OAuthProvider) => set({ activeProvider, error: null }),
    finish: () => set({ submitting: false, approving: false, activeProvider: null }),
    redirect: () => set({ redirecting: true }),
  };
}
