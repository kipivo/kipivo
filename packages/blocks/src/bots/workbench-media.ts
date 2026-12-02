import { useSyncExternalStore } from "react";

function mediaQuery(query: string) {
  return {
    subscribe(onChange: () => void) {
      const media = window.matchMedia(query);
      media.addEventListener("change", onChange);
      return () => media.removeEventListener("change", onChange);
    },
    matches: () => window.matchMedia(query).matches,
  };
}

const threadSidebar = mediaQuery("(min-width: 64rem)");
const contextPanel = mediaQuery("(min-width: 80rem)");
const serverMatches = () => false;

export function useWorkbenchMedia(panel: "threads" | "context") {
  const { subscribe, matches } = panel === "threads" ? threadSidebar : contextPanel;
  return useSyncExternalStore(subscribe, matches, serverMatches);
}
