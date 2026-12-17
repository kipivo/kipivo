import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react";
// Use public per-icon exports so development SSR loads only the icons we render.
import Activity01Icon from "@hugeicons/core-free-icons/Activity01Icon";
import Add01Icon from "@hugeicons/core-free-icons/Add01Icon";
import ArrowDown01Icon from "@hugeicons/core-free-icons/ArrowDown01Icon";
import AtIcon from "@hugeicons/core-free-icons/AtIcon";
import BlocksIcon from "@hugeicons/core-free-icons/BlocksIcon";
import BotIcon from "@hugeicons/core-free-icons/BotIcon";
import BubbleChatIcon from "@hugeicons/core-free-icons/BubbleChatIcon";
import Calendar03Icon from "@hugeicons/core-free-icons/Calendar03Icon";
import Cancel01Icon from "@hugeicons/core-free-icons/Cancel01Icon";
import CheckListIcon from "@hugeicons/core-free-icons/CheckListIcon";
import CheckmarkSquare02Icon from "@hugeicons/core-free-icons/CheckmarkSquare02Icon";
import Comment01Icon from "@hugeicons/core-free-icons/Comment01Icon";
import Copy01Icon from "@hugeicons/core-free-icons/Copy01Icon";
import CpuIcon from "@hugeicons/core-free-icons/CpuIcon";
import Delete02Icon from "@hugeicons/core-free-icons/Delete02Icon";
import Download01Icon from "@hugeicons/core-free-icons/Download01Icon";
import Globe02Icon from "@hugeicons/core-free-icons/Globe02Icon";
import HashtagIcon from "@hugeicons/core-free-icons/HashtagIcon";
import HierarchyIcon from "@hugeicons/core-free-icons/HierarchyIcon";
import InformationCircleIcon from "@hugeicons/core-free-icons/InformationCircleIcon";
import Layers01Icon from "@hugeicons/core-free-icons/Layers01Icon";
import Layout2ColumnIcon from "@hugeicons/core-free-icons/Layout2ColumnIcon";
import PencilEdit02Icon from "@hugeicons/core-free-icons/PencilEdit02Icon";
import PinIcon from "@hugeicons/core-free-icons/PinIcon";
import PinOffIcon from "@hugeicons/core-free-icons/PinOffIcon";
import Plug01Icon from "@hugeicons/core-free-icons/Plug01Icon";
import PreferenceHorizontalIcon from "@hugeicons/core-free-icons/PreferenceHorizontalIcon";
import PuzzleIcon from "@hugeicons/core-free-icons/PuzzleIcon";
import RotateLeft01Icon from "@hugeicons/core-free-icons/RotateLeft01Icon";
import Route01Icon from "@hugeicons/core-free-icons/Route01Icon";
import Search01Icon from "@hugeicons/core-free-icons/Search01Icon";
import SecurityCheckIcon from "@hugeicons/core-free-icons/SecurityCheckIcon";
import Settings02Icon from "@hugeicons/core-free-icons/Settings02Icon";
import SidebarLeftIcon from "@hugeicons/core-free-icons/SidebarLeftIcon";
import SparklesIcon from "@hugeicons/core-free-icons/SparklesIcon";
import Tick02Icon from "@hugeicons/core-free-icons/Tick02Icon";
import UndoIcon from "@hugeicons/core-free-icons/UndoIcon";
import UserIcon from "@hugeicons/core-free-icons/UserIcon";
import UserMultipleIcon from "@hugeicons/core-free-icons/UserMultipleIcon";
import WavingHand01Icon from "@hugeicons/core-free-icons/WavingHand01Icon";

export type IconProps = {
  size?: number;
  strokeWidth?: number;
  className?: string;
};

function createIcon(icon: IconSvgElement) {
  return function KipivoHugeicon({ size = 16, strokeWidth = 1.8, className }: IconProps) {
    return (
      <HugeiconsIcon
        icon={icon}
        size={size}
        strokeWidth={strokeWidth}
        className={className}
        aria-hidden="true"
      />
    );
  };
}

export const Activity = createIcon(Activity01Icon);
export const AtSign = createIcon(AtIcon);
export const Blocks = createIcon(BlocksIcon);
export const Bot = createIcon(BotIcon);
export const CalendarClock = createIcon(Calendar03Icon);
export const Check = createIcon(Tick02Icon);
export const CheckSquare = createIcon(CheckmarkSquare02Icon);
export const ChevronDown = createIcon(ArrowDown01Icon);
export const Columns2 = createIcon(Layout2ColumnIcon);
export const Copy = createIcon(Copy01Icon);
export const Cpu = createIcon(CpuIcon);
export const Download = createIcon(Download01Icon);
export const Globe = createIcon(Globe02Icon);
export const Hand = createIcon(WavingHand01Icon);
export const Hash = createIcon(HashtagIcon);
export const Info = createIcon(InformationCircleIcon);
export const Layers = createIcon(Layers01Icon);
export const ListChecks = createIcon(CheckListIcon);
export const ListTree = createIcon(HierarchyIcon);
export const MessageSquare = createIcon(BubbleChatIcon);
export const MessageSquareText = createIcon(Comment01Icon);
export const PanelLeft = createIcon(SidebarLeftIcon);
export const Pencil = createIcon(PencilEdit02Icon);
export const Pin = createIcon(PinIcon);
export const PinOff = createIcon(PinOffIcon);
export const Plug = createIcon(Plug01Icon);
export const Plus = createIcon(Add01Icon);
export const Puzzle = createIcon(PuzzleIcon);
export const RotateCcw = createIcon(RotateLeft01Icon);
export const Route = createIcon(Route01Icon);
export const Search = createIcon(Search01Icon);
export const Settings2 = createIcon(Settings02Icon);
export const ShieldCheck = createIcon(SecurityCheckIcon);
export const SlidersHorizontal = createIcon(PreferenceHorizontalIcon);
export const Sparkles = createIcon(SparklesIcon);
export const Trash2 = createIcon(Delete02Icon);
export const Undo2 = createIcon(UndoIcon);
export const User = createIcon(UserIcon);
export const Users = createIcon(UserMultipleIcon);
export const X = createIcon(Cancel01Icon);
