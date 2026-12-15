import { useCallback, useEffect, useState } from "react";
import { Chat } from "../../mygo.gen";
export function useCleanup() {
  const [count, setCount] = useState<number | null>(0);
  const [retrying, setRetrying] = useState(false);
  const refresh = useCallback(async () => {
    try {
      setCount(await Chat.pendingFileCount());
    } catch {
      setCount(null);
    }
  }, []);
  useEffect(() => {
    void Chat.pendingFileCount().then(setCount, () => setCount(null));
  }, []);
  async function retry() {
    setRetrying(true);
    try {
      setCount(await Chat.retryPendingFileCleanups());
    } catch {
      setCount(null);
    } finally {
      setRetrying(false);
    }
  }
  return { refresh, count, retrying, retry };
}
