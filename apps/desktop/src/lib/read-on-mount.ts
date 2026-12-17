// Start a one-shot bridge read only if the effect survives the current turn.
// Strict Mode can discard an initial mount before a native call can be cancelled.
export function readOnMount<T>(
  read: () => Promise<T>,
  accept: (value: T) => void,
  failed?: (error: unknown) => void,
) {
  let live = true;
  queueMicrotask(async () => {
    if (!live) return;
    let value: T;
    try {
      value = await read();
    } catch (error) {
      if (live) failed?.(error);
      return;
    }
    if (live) accept(value);
  });
  return () => {
    live = false;
  };
}
