import { Link } from "@tanstack/react-router";
import { isMyGo } from "mygo-runtime";
import { KipivoIcon } from "@kipivo/ui";
import { useSession } from "../auth/session-gate";
import { LocalConversationsPanel } from "../chat";

export function HomeView() {
  const { user } = useSession();
  if (!user) return null;
  if (isMyGo())
    return (
      <LocalConversationsPanel
        key={user.workspaceId ?? user.id}
        workspaceId={user.workspaceId ?? user.id}
      />
    );
  return (
    <div className="w-full text-center">
      <KipivoIcon size={108} className="mx-auto block" />
      <h1 className="mt-[22px] mb-2 text-[36px] leading-[1.12] font-[680] tracking-[-0.05em]">
        Kipivo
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
