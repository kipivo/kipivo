export async function removeServer(
  remove: () => Promise<{ removed: boolean }>,
  refresh: () => Promise<void>,
) {
  const { removed } = await remove();
  await refresh();
  return removed;
}
