// MyGo models the Go fallback for unknown JSON members as an index signature.
// Only keys with a generated result are callable. Keep null for clearing an
// answer overlay, but require explicit values for drafts, plans and decisions.
type Payload<K, T> = keyof T extends never
  ? Record<string, never>
  : K extends "answer.edit"
    ? T
    : { [P in keyof T as string extends P ? never : P]: Exclude<T[P], null> };

export function bridgeOperation<Input, Output extends object>(
  send: (input: Input) => Promise<Output>,
) {
  return async <K extends keyof Input & keyof Output & string>(
    key: K,
    payload: Payload<K, NonNullable<Input[NoInfer<K>]>>,
  ): Promise<NonNullable<Output[K]>> => {
    // TypeScript widens computed object keys to string.
    const result = await send({ [key]: payload } as Input);
    const value = result?.[key];
    if (value == null || Object.keys(result).length !== 1)
      throw new Error("Invalid bridge response");
    return value;
  };
}
