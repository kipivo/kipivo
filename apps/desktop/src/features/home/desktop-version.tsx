import { useEffect, useState } from "react";
import { Desktop, type BuildInfo } from "../../mygo.gen";

const systems: Record<string, string> = {
  darwin: "macOS",
  windows: "Windows",
  linux: "Linux",
};

export function DesktopVersion() {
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
