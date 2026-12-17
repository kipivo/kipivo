import { useEffect, useState } from "react";
import { readOnMount } from "../../lib/read-on-mount";
import { forgetPending, pendingID, recoverSchedule } from "./bridge";
import { toast } from "@kipivo/ui/toast";

// Reopen and focus are recovery opportunities even when the original wake
// was lost. Nothing here can submit a second command.
export function useScheduleReceipt(key: string) {
  const [unknown, setUnknown] = useState("");
  const [revision, reload] = useState(0);
  useEffect(() => {
    let stop: (() => void) | undefined;
    function check() {
      stop?.();
      const id = pendingID(key);
      if (!id) {
        setUnknown("");
        return;
      }
      stop = readOnMount(
        (signal) => recoverSchedule(key, id, signal),
        (receipt) => {
          if (receipt) toast.success("已确认上次定时操作成功");
          setUnknown(receipt ? "" : id);
        },
        () => setUnknown(id),
      );
    }
    check();
    window.addEventListener("focus", check);
    return () => {
      stop?.();
      window.removeEventListener("focus", check);
    };
  }, [key, revision]);
  return {
    unknown,
    refresh: () => reload((x) => x + 1),
    dismiss: () => {
      if (
        unknown &&
        window.confirm(
          "请先在定时任务中核对执行状态。忽略这条未确认记录后，再次创建可能造成重复任务。仍要忽略？",
        )
      ) {
        forgetPending(key, unknown);
        setUnknown("");
      }
    },
  };
}
