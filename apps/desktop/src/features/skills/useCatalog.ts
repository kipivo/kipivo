import { useEffect, useRef, useState } from "react";
import { formatAppError } from "../../lib/app-error";
import { readOnMount } from "../../lib/read-on-mount";
import { Automations, type CatalogCommand, type CatalogUpdate } from "../../mygo.gen";

type Catalog = Exclude<keyof CatalogUpdate, "refreshFailed">;
// The native decoder captures unknown keys. Only declared operations are callable.
type Commands = { [P in keyof CatalogCommand as string extends P ? never : P]: CatalogCommand[P] };
type Command<K extends Catalog> = Extract<keyof Commands, `${K}.${string}`>;
type Payload<C extends keyof Commands> = {
  [P in keyof Required<CatalogCommand>[C]]: NonNullable<Required<CatalogCommand>[C][P]>;
};

const catalogs: {
  [K in Catalog]: {
    read: (bot: string) => Promise<NonNullable<CatalogUpdate[K]>>;
    readError: string;
    actionError: string;
  };
} = {
  skills: {
    read: Automations.listSkills,
    readError: "读取技能失败",
    actionError: "无法处理技能，请检查文件格式或重新打开设置。",
  },
  plugins: {
    read: Automations.listPlugins,
    readError: "读取插件失败，请重新打开设置。",
    actionError: "无法处理插件，请重新打开设置。",
  },
  servers: {
    read: Automations.listServers,
    readError: "读取 MCP 服务失败",
    actionError: "无法连接或更新服务，请检查本机 HTTP 地址及工具列表。",
  },
};

// Each settings panel is keyed by Bot. Restrict invoke to the current catalog
// and derive both the command payload and the returned rows from MyGo.
export function useCatalog<K extends Catalog>(catalog: K, bot: string, onRejected?: () => void) {
  const { read, readError, actionError } = catalogs[catalog];
  const [items, setItems] = useState<CatalogUpdate[K]>();
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const live = useRef(false);
  useEffect(() => {
    live.current = true;
    const stop = readOnMount(
      () => read(bot),
      (rows) => {
        setItems(rows);
        setBusy(false);
      },
      () => {
        setError(readError);
        setBusy(false);
      },
    );
    return () => {
      live.current = false;
      stop();
    };
  }, [bot, read, readError]);

  async function act(action: () => Promise<void>) {
    setError("");
    setBusy(true);
    try {
      await action();
    } catch (e) {
      setError(formatAppError(e, actionError));
    } finally {
      setBusy(false);
    }
  }

  function invoke<C extends Command<K>>(command: C, payload: Payload<C>, saved?: () => void) {
    return act(async () => {
      let update: CatalogUpdate;
      try {
        update = await Automations.invoke(bot, { [command]: payload });
      } catch (e) {
        if (!live.current) return;
        onRejected?.();
        setItems(await read(bot).catch(() => undefined));
        throw e;
      }
      if (!live.current) return;
      saved?.();
      const rows = update[catalog];
      if (rows && !update.refreshFailed) {
        setItems(rows);
        return;
      }
      // The write committed. Retry only the read, never the command.
      try {
        setItems(await read(bot));
      } catch {
        setItems(undefined);
        setError("修改已保存，列表刷新失败。请重新打开设置。");
      }
    });
  }
  return { items: items ?? [], busy, error, setError, act, invoke };
}
