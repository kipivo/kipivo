import { KipivoIcon } from "@kipivo/ui";
import { Plug } from "lucide-react";
import type { ChatModel } from "../../lib/agent.js";

export function ModelIcon({ model, size = 16 }: { model: ChatModel; size?: number }) {
  if (model.kind === "kipivo") return <KipivoIcon size={size} className="shrink-0" />;
  if (model.kind === "acp") return <Plug size={size} />;
  if (model.kind === "pi") {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 4 4"
        aria-hidden="true"
        className="shrink-0 text-ink"
        fill="currentColor"
        shapeRendering="crispEdges"
      >
        <path d="M0 0h3v2H2V1H1v1h1v1H1v1H0zM3 2h1v2H3z" />
      </svg>
    );
  }
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinejoin="round"
    >
      {[0, 60, 120, 180, 240, 300].map((angle) => (
        <path
          key={angle}
          transform={`rotate(${angle} 12 12)`}
          d="M8.5 14.02V6.8a5.1 5.1 0 0 1 9.52-2.55l.44.77M8.5 9.98 14.72 6.4"
        />
      ))}
    </svg>
  );
}
