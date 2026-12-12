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
