import type { Profile } from "@kipivo/agent/local";

export async function stopOrphan(profile: Profile) {
  const host = await import("@kipivo/daemon");
  return host.stopOrphan(profile, "guest");
}

export async function serve(profile: Profile, recover: boolean) {
  try {
    const host = await import("@kipivo/daemon");
    await host.serve(profile, recover);
    return 0;
  } catch {
    console.error("Could not own the task queue. Check service status and profile permissions.");
    return 1;
  }
}
