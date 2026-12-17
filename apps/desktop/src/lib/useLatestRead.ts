import { useEffect, useRef } from "react";

// For reads started by a button or text edit. A new request supersedes the
// previous one. A keyed panel also releases the request when it unmounts.
export function useLatestRead() {
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  return {
    cancel: () => pending.current?.abort(),
    start() {
      pending.current?.abort();
      pending.current = new AbortController();
      return pending.current.signal;
    },
  };
}
