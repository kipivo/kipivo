module.exports = {
  extraSources: [
    // The approval config plugin reads this source when it generates AppDelegate.swift.
    {
      type: "file",
      filePath: "plugins/KipivoApprovalNotificationDelegate.swift",
      reasons: ["approvalNotificationDelegate"],
    },
    // Keep OTA bundles on the build's origin, which is also embedded for iOS approval actions.
    {
      type: "contents",
      id: "EXPO_PUBLIC_API_URL",
      contents: process.env.EXPO_PUBLIC_API_URL ?? "",
      reasons: ["controlPlaneOrigin"],
    },
  ],
};
