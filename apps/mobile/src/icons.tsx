import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react-native";
import {
  Add01Icon,
  AiBrain01Icon,
  Analytics01Icon,
  ArrowDown01Icon,
  ArrowRight01Icon,
  ArrowUpRight01Icon,
  Bookmark01Icon,
  BotIcon,
  BubbleChatIcon,
  Cancel01Icon,
  CheckListIcon,
  Clock01Icon,
  CloudIcon,
  CommandLineIcon,
  ContrastIcon,
  DashboardSquare01Icon,
  File01Icon,
  Folder01Icon,
  GitBranchIcon,
  GitCommitIcon,
  Globe02Icon,
  HelpCircleIcon,
  InformationCircleIcon,
  LaptopIcon,
  LaptopPhoneSyncIcon,
  Layers01Icon,
  Logout01Icon,
  Notification01Icon,
  PencilEdit02Icon,
  PinIcon,
  PlayCircleIcon,
  Plug01Icon,
  PuzzleIcon,
  Search01Icon,
  SentIcon,
  ServerStack01Icon,
  Shield01Icon,
  SlidersHorizontalIcon,
  SquareLock02Icon,
  TaskDone01Icon,
  Tick02Icon,
  VibrateIcon,
  Wrench01Icon,
} from "@kipivo/icons";

export const mobileIcons = {
  "account-tree": GitBranchIcon,
  add: Add01Icon,
  "admin-panel-settings": Shield01Icon,
  assignment: TaskDone01Icon,
  bookmarks: Bookmark01Icon,
  build: Wrench01Icon,
  cable: Plug01Icon,
  check: Tick02Icon,
  checklist: CheckListIcon,
  "chevron-right": ArrowRight01Icon,
  close: Cancel01Icon,
  cloud: CloudIcon,
  commit: GitCommitIcon,
  computer: LaptopIcon,
  contrast: ContrastIcon,
  dashboard: DashboardSquare01Icon,
  description: File01Icon,
  devices: LaptopPhoneSyncIcon,
  dns: ServerStack01Icon,
  edit: PencilEdit02Icon,
  "expand-more": ArrowDown01Icon,
  extension: PuzzleIcon,
  "fact-check": TaskDone01Icon,
  "folder-open": Folder01Icon,
  forum: BubbleChatIcon,
  "help-outline": HelpCircleIcon,
  "info-outline": InformationCircleIcon,
  insights: Analytics01Icon,
  language: Globe02Icon,
  "lock-outline": SquareLock02Icon,
  logout: Logout01Icon,
  "notifications-none": Notification01Icon,
  "open-in-new": ArrowUpRight01Icon,
  "play-circle-outline": PlayCircleIcon,
  psychology: AiBrain01Icon,
  "push-pin": PinIcon,
  rule: Shield01Icon,
  schedule: Clock01Icon,
  search: Search01Icon,
  send: SentIcon,
  "smart-toy": BotIcon,
  terminal: CommandLineIcon,
  tune: SlidersHorizontalIcon,
  vibration: VibrateIcon,
  workspaces: Layers01Icon,
} as const satisfies Record<string, IconSvgElement>;

export type MobileIconName = keyof typeof mobileIcons;

export function MobileIcon({
  icon,
  size = 20,
  color,
  strokeWidth = 1.75,
}: {
  icon: IconSvgElement;
  size?: number;
  color: string;
  strokeWidth?: number;
}) {
  return (
    <HugeiconsIcon
      icon={icon}
      size={size}
      color={color}
      strokeWidth={strokeWidth}
      accessible={false}
    />
  );
}
