import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react";
import {
  Activity01Icon,
  Add01Icon,
  ArrowDown01Icon,
  AtIcon,
  BlocksIcon,
  BotIcon,
  BubbleChatIcon,
  Calendar03Icon,
  Cancel01Icon,
  CheckListIcon,
  CheckmarkSquare02Icon,
  Comment01Icon,
  Copy01Icon,
  CpuIcon,
  Delete02Icon,
  Download01Icon,
  Globe02Icon,
  HashtagIcon,
  HierarchyIcon,
  InformationCircleIcon,
  Layers01Icon,
  Layout2ColumnIcon,
  PencilEdit02Icon,
  PinIcon,
  PinOffIcon,
  Plug01Icon,
  PreferenceHorizontalIcon,
  PuzzleIcon,
  RotateLeft01Icon,
  Route01Icon,
  Search01Icon,
  SecurityCheckIcon,
  Settings02Icon,
  SidebarLeftIcon,
  SparklesIcon,
  Tick02Icon,
  UndoIcon,
  UserIcon,
  UserMultipleIcon,
  WavingHand01Icon,
} from "@hugeicons/core-free-icons";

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
