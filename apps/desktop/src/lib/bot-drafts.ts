export function botSelectionKey(userId: string) {
  return `kipivo.bot.selection.${JSON.stringify(userId)}`;
}

export function forgetBotPreferences(store: Storage, userKey: string, id: string) {
  if (store.getItem(userKey) === id) store.removeItem(userKey);
  const key = `${userKey}.${id}`;
  for (let i = store.length - 1; i >= 0; i--) {
    const item = store.key(i);
    if (item === key || item?.startsWith(key + ".")) store.removeItem(item);
  }
}

export function saveChatSelection(store: Storage, key: string, selection: string) {
  if (selection) store.setItem(key + ".model", selection);
  else store.removeItem(key + ".model");
}

// A thread started in the floating window has no attached folders. Opening it
// in the main window must not implicitly add every project to the next turn.
export function saveFloatingThread(
  store: Storage,
  userId: string,
  botId: string,
  thread: string,
  selection: string,
) {
  const key = `${botSelectionKey(userId)}.${botId}.${thread}`;
  // The main window owns the destination and folder selection of its draft.
  if (store.getItem(key + ".draft") !== null) return;
  if (store.getItem(key + ".folders") === null) store.setItem(key + ".folders", "[]");
  saveChatSelection(store, key, selection);
}

// Until the first successful send there is no thread ID. Retain its model
// only while there is text to restore. A fresh composer starts on the default.
export function saveChatDraft(
  store: Storage,
  key: string,
  thread: string | undefined,
  draft: string,
  selection: string,
) {
  if (draft) store.setItem(key + ".draft", draft);
  else store.removeItem(key + ".draft");
  saveChatSelection(store, key, thread || draft ? selection : "");
}
