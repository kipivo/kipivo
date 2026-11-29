import { createContext, useContext } from "react";

export const MobileAuthContext = createContext<{
  reload: () => Promise<void>;
  signedOut: (cleanupFailed: boolean) => void;
  cleanupFailed: boolean;
} | null>(null);

export function useMobileAuth() {
  const context = useContext(MobileAuthContext);
  if (!context) throw new Error("Missing mobile auth context");
  return context;
}
