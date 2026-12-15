import { ClientOnly, Link } from "@tanstack/react-router";
import { isMyGo } from "mygo-runtime";
import { KipivoIcon } from "@kipivo/ui";
import { LocalConversationsPanel } from "../chat";
import { DesktopVersion } from "./DesktopVersion";

export function HomeView() {
  return (
    <div className="w-full -translate-y-2.5 text-center">
      <KipivoIcon size={108} className="mx-auto block" />
      <h1 className="mt-[22px] mb-2 text-[36px] leading-[1.12] font-[680] tracking-[-0.05em]">
        Kipivo <span className="font-[420] text-secondary">Next</span>
      </h1>
      <output className="m-0 text-sm leading-[1.65] text-secondary">
        <ClientOnly fallback="正在启动…">
          {isMyGo() ? (
            <DesktopVersion />
          ) : (
            <span className="inline-flex items-center gap-2">
              <span>浏览器预览</span>
              <span aria-hidden="true">·</span>
              <Link to="/login" className="text-ink underline underline-offset-4 hover:text-accent">
                账号登录
              </Link>
            </span>
          )}
        </ClientOnly>
      </output>
      <ClientOnly>{isMyGo() ? <LocalConversationsPanel /> : null}</ClientOnly>
    </div>
  );
}
