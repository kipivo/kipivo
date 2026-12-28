import {
  listProviderCredentials,
  ProviderCredentialInputError,
  removeProviderCredential,
  setProviderCredential,
} from "@kipivo/db/credentials";
import { api, requireSession } from "./base.js";

function requireEncryptionKey(
  context: { credentialEncryptionKey?: string },
  unavailable: () => Error,
) {
  if (!context.credentialEncryptionKey) throw unavailable();
  return context.credentialEncryptionKey;
}

export const credentialsProcedures = {
  list: api.credentials.list.handler(async ({ context, errors }) => {
    const current = await requireSession(context, errors.UNAUTHORIZED);
    requireEncryptionKey(context, errors.SERVICE_UNAVAILABLE);
    return listProviderCredentials(context.db, current.user.id);
  }),
  set: api.credentials.set.handler(async ({ context, input, errors }) => {
    const current = await requireSession(context, errors.UNAUTHORIZED);
    const encryptionKey = requireEncryptionKey(context, errors.SERVICE_UNAVAILABLE);
    try {
      return await setProviderCredential(context.db, {
        userId: current.user.id,
        provider: input.provider,
        purpose: input.purpose,
        secret: input.key,
        encryptionKey,
      });
    } catch (error) {
      if (error instanceof ProviderCredentialInputError) throw errors.BAD_REQUEST();
      throw errors.SERVICE_UNAVAILABLE();
    }
  }),
  remove: api.credentials.remove.handler(async ({ context, input, errors }) => {
    const current = await requireSession(context, errors.UNAUTHORIZED);
    requireEncryptionKey(context, errors.SERVICE_UNAVAILABLE);
    await removeProviderCredential(context.db, {
      userId: current.user.id,
      provider: input.provider,
      purpose: input.purpose,
    });
    return { ...input, status: true as const };
  }),
};
