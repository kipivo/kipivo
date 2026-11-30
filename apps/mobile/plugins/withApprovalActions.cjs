const { withAppDelegate, withEntitlementsPlist, withInfoPlist } = require("expo/config-plugins");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");

module.exports = function withApprovalActions(config) {
  config = withEntitlementsPlist(config, (mod) => {
    mod.modResults["com.apple.developer.usernotifications.time-sensitive"] = true;
    return mod;
  });
  config = withInfoPlist(config, (mod) => {
    const origin = process.env.EXPO_PUBLIC_API_URL;
    if (origin) {
      const url = new URL(origin);
      if (
        url.protocol === "https:" &&
        !url.username &&
        !url.password &&
        url.pathname === "/" &&
        !url.search &&
        !url.hash
      )
        mod.modResults.KipivoApprovalOrigin = url.origin;
    }
    return mod;
  });
  return withAppDelegate(config, (mod) => {
    if (mod.modResults.language !== "swift")
      throw new Error("Kipivo approval actions require Swift");
    const source = mod.modResults.contents;
    if (source.includes("KipivoApprovalNotificationDelegate.shared.install()")) return mod;
    const launch =
      /didFinishLaunchingWithOptions launchOptions: \[UIApplication\.LaunchOptionsKey: Any\]\?[^\n]*\n\s*\) -> Bool \{/;
    if (!launch.test(source))
      throw new Error("Kipivo approval actions could not find AppDelegate launch");
    mod.modResults.contents =
      source.replace(launch, "$&\n    KipivoApprovalNotificationDelegate.shared.install()") +
      "\n" +
      readFileSync(join(__dirname, "KipivoApprovalNotificationDelegate.swift"), "utf8");
    return mod;
  });
};
