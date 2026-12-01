const paths = {
  bell: "M18 8a6 6 0 0 0-12 0c0 5-3 6-3 8h18c0-2-3-3-3-8m-8 12a2 2 0 0 0 4 0",
  workspaces: "M4 4h6v6H4zm10 0h6v6h-6zM4 14h6v6H4zm10 0h6v6h-6z",
  bots: "M12 4v3m-3-3h6M5 7h14v12H5zM2 12h3m14 0h3m-13 0v2m6-2v2",
  activity: "M2 12h4l3-7 5 14 3-7h5",
  projects: "M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9H3z",
  files: "M6 3h8l4 4v14H6zm8 0v5h4M9 12h6m-6 4h6",
  runners: "M3 4h18v13H3zM8 21h8m-4-4v4",
  integrations: "M9 3v5m6-5v5M7 8h10v4a5 5 0 0 1-10 0zm5 9v4",
  settings: "M4 7h16M4 17h16M9 4v6m6 4v6",
  search: "M15 15l5 5m-3-10a7 7 0 1 1-14 0 7 7 0 0 1 14 0z",
  plus: "M12 5v14M5 12h14",
  collapse: "M3 5h18v14H3zm6 0v14m7-10-3 3 3 3",
  expand: "M3 5h18v14H3zm6 0v14m4-10 3 3-3 3",
  menu: "M4 6h16M4 12h16M4 18h16",
  close: "m6 6 12 12M18 6 6 18",
  theme: "M12 3a9 9 0 1 0 9 9c-5 2-11-4-9-9z",
  logout: "M10 5H4v14h6m5-11 4 4-4 4m-6-4h10",
  account: "M16 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0zm-11 12v-2a7 7 0 0 1 14 0v2",
  chevrons: "m8 15 4 4 4-4m-8-6 4-4 4 4",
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

export function SidebarIcon({ name }: { name: keyof typeof paths }) {
  return (
    <svg
      aria-hidden
      viewBox="0 0 24 24"
      className="size-4 shrink-0"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={paths[name]} />
    </svg>
  );
}
