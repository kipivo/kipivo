export type ResolveResult<T> =
  | { status: "resolved"; value: T }
  | { status: "ambiguous"; candidates: T[] }
  | { status: "not_found" };

export function resolveMatches<T>(matches: T[]): ResolveResult<T> {
  if (matches.length === 0) return { status: "not_found" };
  if (matches.length === 1) return { status: "resolved", value: matches[0]! };
  return { status: "ambiguous", candidates: matches };
}
