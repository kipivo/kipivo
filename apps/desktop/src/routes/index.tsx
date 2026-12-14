import { ClientOnly, createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { isMyGo } from "mygo-runtime";
import { KipivoIcon, ThemePicker } from "@kipivo/ui";
import { Desktop, type BuildInfo } from "../mygo.gen";

export const Route = createFileRoute("/")({ component: Home });

const systems: Record<string, string> = { darwin: "macOS", windows: "Windows", linux: "Linux" };

function DesktopVersion() {
  const [info, setInfo] = useState<BuildInfo | "error" | null>(null);
  useEffect(() => {
    let active = true;
    Desktop.info().then(
      (build) => {
        if (active) setInfo(build);
      },
      () => {
        if (active) setInfo("error");
      },
    );
    return () => {
      active = false;
    };
  }, []);

  if (!info) return "正在启动…";
  if (info === "error") return "无法读取桌面版本信息";
  return (
    <>
      {info.version ? "v" + info.version : "开发版"} · {systems[info.platform] ?? info.platform}{" "}
      {info.arch}
    </>
  );
}

function Home() {
  return (
    <main>
      <aside>
        <ClientOnly>
          <ThemePicker />
        </ClientOnly>
      </aside>
      <div className="identity">
        <KipivoIcon size={108} />
        <h1>
          Kipivo <span>Next</span>
        </h1>
        <output>
          <ClientOnly fallback="正在启动…">
            {isMyGo() ? <DesktopVersion /> : "浏览器预览"}
          </ClientOnly>
        </output>
      </div>
    </main>
  );
}
