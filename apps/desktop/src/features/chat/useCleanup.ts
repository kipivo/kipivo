import { chatClient } from "./bridge";
import { useState } from "react";
export function useCleanup() {
  const [count, setCount] = useState<number | null>(0);
  const [retrying, setRetrying] = useState(false);
  async function retry() {
    setRetrying(true);
    try {
      setCount(await chatClient.invoke("cleanup.retry", {}));
    } catch {
      setCount(null);
    } finally {
      setRetrying(false);
    }
  }
  return { setCount, count, retrying, retry };
}
