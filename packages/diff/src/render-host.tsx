import { createContext, useContext, type ReactNode } from "react";

type RenderHost = { copyText?: (text: string) => void | Promise<void> };

const RenderHostContext = createContext<RenderHost>({});

export function RenderHostProvider({ copyText, children }: RenderHost & { children: ReactNode }) {
  return <RenderHostContext.Provider value={{ copyText }}>{children}</RenderHostContext.Provider>;
}

export const useRenderHost = () => useContext(RenderHostContext);
