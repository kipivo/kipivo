import {
  Add01Icon,
  ArrowDown01Icon,
  BotIcon,
  Cancel01Icon,
  Clock01Icon,
  File01Icon,
  Folder01Icon,
  Icon,
  Layout01Icon,
  Logout01Icon,
  Menu01Icon,
  Notification01Icon,
  PaintBoardIcon,
  Plug01Icon,
  Pulse01Icon,
  PuzzleIcon,
  Search01Icon,
  ServerStack01Icon,
  Settings02Icon,
  SidebarLeft01Icon,
  SidebarRight01Icon,
  UserCircleIcon,
} from "@kipivo/ui/icons";

const icons = {
  bell: Notification01Icon,
  workspaces: Layout01Icon,
  bots: BotIcon,
  activity: Pulse01Icon,
  routines: Clock01Icon,
  projects: Folder01Icon,
  files: File01Icon,
  runners: ServerStack01Icon,
  plugins: PuzzleIcon,
  integrations: Plug01Icon,
  settings: Settings02Icon,
  search: Search01Icon,
  plus: Add01Icon,
  close: Cancel01Icon,
  menu: Menu01Icon,
  collapse: SidebarLeft01Icon,
  expand: SidebarRight01Icon,
  theme: PaintBoardIcon,
  logout: Logout01Icon,
  account: UserCircleIcon,
  chevrons: ArrowDown01Icon,
} as const;

export function BrandMark({ className = "size-5" }: { className?: string }) {
  return (
    <svg aria-hidden viewBox="0 0 512 512" className={`${className} shrink-0`} fill="none">
      <rect width="512" height="512" rx="124" fill="#111112" />
      <g stroke="#FF6B4A" strokeWidth="72" strokeLinecap="round" strokeLinejoin="round">
        <line x1="148" y1="138" x2="148" y2="388" />
        <line x1="272" y1="156" x2="148" y2="280" />
        <line x1="187" y1="248" x2="298" y2="388" />
      </g>
      <circle cx="368" cy="128" r="40" fill="#FFB02E" />
    </svg>
  );
}

export function SidebarIcon({ name }: { name: keyof typeof icons }) {
  return <Icon icon={icons[name]} aria-hidden className="size-4 shrink-0" strokeWidth={1.75} />;
}
