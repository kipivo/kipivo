import { Boxes, Orbit, Plug, Sparkles, Sun } from "lucide-react";
import type { ChatModel } from "../../lib/agent.ts";

export function ModelIcon({ model, size = 16 }: { model: ChatModel; size?: number }) {
  if (model.kind === "acp") return <Plug size={size} />;
  if (model.kind === "codex" || model.provider.startsWith("openai")) {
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
  if (model.provider.includes("anthropic")) return <Sun size={size} className="text-orange-500" />;
  if (model.provider.includes("google")) return <Sparkles size={size} className="text-blue-500" />;
  return model.id ? <Orbit size={size} /> : <Boxes size={size} />;
}
