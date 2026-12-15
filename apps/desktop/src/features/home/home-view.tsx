import { Link } from "@tanstack/react-router";
import { isMyGo } from "mygo-runtime";
import { KipivoIcon } from "@kipivo/ui";
import { LocalConversationsPanel } from "../chat";

export function HomeView() {
  if (isMyGo()) return <LocalConversationsPanel />;
  return (
    <div className="w-full text-center">
      <KipivoIcon size={108} className="mx-auto block" />
      <h1 className="mt-[22px] mb-2 text-[36px] leading-[1.12] font-[680] tracking-[-0.05em]">
        Kipivo <span className="font-[420] text-secondary">Next</span>
      </h1>
      <output className="inline-flex items-center gap-2 text-sm text-secondary">
        浏览器预览
        <span aria-hidden="true">·</span>
        <Link to="/login" className="text-ink underline underline-offset-4 hover:text-accent">
          账号设置
        </Link>
      </output>
    </div>
  );
}
