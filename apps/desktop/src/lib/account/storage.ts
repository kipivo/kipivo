import { commands } from "../account.bindings.gen.ts";

export const credentials = {
  load: () => commands.loadToken(),
  save: (token: string) => commands.saveToken(token),
  confirm: (writeId: number) => commands.confirmTokenSave(writeId),
  delete: (token: string) => commands.deleteToken(token),
};
