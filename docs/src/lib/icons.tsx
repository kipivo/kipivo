import BookOpen01Icon from "@hugeicons/core-free-icons/BookOpen01Icon";
import ComputerTerminal01Icon from "@hugeicons/core-free-icons/ComputerTerminal01Icon";
import Layers01Icon from "@hugeicons/core-free-icons/Layers01Icon";
import Plug01Icon from "@hugeicons/core-free-icons/Plug01Icon";
import Rocket01Icon from "@hugeicons/core-free-icons/Rocket01Icon";
import ServerStack01Icon from "@hugeicons/core-free-icons/ServerStack01Icon";
import ShieldCheckIcon from "@hugeicons/core-free-icons/ShieldCheckIcon";
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react";
import type { ReactElement } from "react";

const iconRegistry: Record<string, IconSvgElement> = {
  BookOpen: BookOpen01Icon,
  Rocket: Rocket01Icon,
  Terminal: ComputerTerminal01Icon,
  ShieldCheck: ShieldCheckIcon,
  Plug: Plug01Icon,
  Server: ServerStack01Icon,
  Layers: Layers01Icon,
};

export function resolveDocIcon(name: string | undefined): ReactElement | undefined {
  if (!name) return undefined;
  const icon = iconRegistry[name];
  if (!icon) return undefined;
  return <HugeiconsIcon icon={icon} size={16} strokeWidth={1.75} />;
}
