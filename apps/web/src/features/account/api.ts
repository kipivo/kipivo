import type { ApiClient, AuthCapabilities } from "@kipivo/contract/api";
import type { AccountError } from "@kipivo/i18n/web";
import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";

export const api = createORPCClient<ApiClient>(new RPCLink({ url: "/api/rpc" }));

export const defaultCapabilities: AuthCapabilities = { providers: [], email: false };

export function callbackErrorKey(code?: string): AccountError | null {
  if (!code) return null;
  switch (code.toLowerCase()) {
    case "email_does_not_match":
      return "oauthMismatch";
    case "account_already_linked_to_different_user":
    case "account_ownership_conflict":
      return "oauthConflict";
    case "unable_to_link_account":
      return "oauthLinkFailed";
    case "invalid_token":
    case "token_expired":
      return "invalidLink";
    default:
      return "oauthLinkFailed";
  }
}

export function providerLabelKey(providerId: string) {
  if (providerId === "github") return "account.providerGithub" as const;
  if (providerId === "google") return "account.providerGoogle" as const;
  return "account.providerCredential" as const;
}
