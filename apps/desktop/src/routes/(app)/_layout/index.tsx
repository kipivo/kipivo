import { ClientOnly, createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { isMyGo } from "mygo-runtime";
import { KipivoIcon } from "@kipivo/ui";
import { Desktop, type BuildInfo } from "../../../mygo.gen";

export const Route = createFileRoute("/(app)/_layout/")({
  component: Home,
});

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
    <div className="-translate-y-2.5 text-center">
      <KipivoIcon size={108} className="mx-auto block" />
      <h1 className="mt-[22px] mb-2 text-[36px] leading-[1.12] font-[680] tracking-[-0.05em]">
        Kipivo <span className="font-[420] text-secondary">Next</span>
      </h1>
      <output className="m-0 text-sm leading-[1.65] text-secondary">
        <ClientOnly fallback="正在启动…">{isMyGo() ? <DesktopVersion /> : "浏览器预览"}</ClientOnly>
      </output>
    </div>
  );
}
