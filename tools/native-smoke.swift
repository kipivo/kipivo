// Run on a logged-in Mac with no other Next instance or development server.
// This checks window creation and shutdown. It cannot assess visual quality.
import AppKit
import Foundation

enum SmokeFailure: Error {
    case otherInstance, unexpectedArtifact, windowTimeout, quitTimeout, failedExit, unexpectedWorkspace
}

func visibleWindow(_ pid: pid_t) -> Bool {
    let info = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID)
    let windows = info as? [[String: Any]] ?? []
    return windows.contains { row in
        guard row[kCGWindowOwnerPID as String] as? Int32 == pid,
              row[kCGWindowLayer as String] as? Int == 0,
              let bounds = row[kCGWindowBounds as String] as? [String: Any],
              let width = bounds["Width"] as? Double,
              let height = bounds["Height"] as? Double else { return false }
        return width >= 480 && height >= 440
    }
}

func waitUntil(_ seconds: Double, _ check: () -> Bool) -> Bool {
    let limit = ProcessInfo.processInfo.systemUptime + seconds
    while ProcessInfo.processInfo.systemUptime < limit {
        if check() { return true }
        RunLoop.current.run(until: Date().addingTimeInterval(0.1))
    }
    return false
}

func smoke() throws {
    let id = "dev.kipivo.next"
    let fileManager = FileManager.default
    let root = URL(fileURLWithPath: fileManager.currentDirectoryPath)
    let app = root.appendingPathComponent("apps/desktop/build/darwin-\(CommandLine.arguments.dropFirst().first ?? "arm64")/Kipivo Next.app")
    guard let bundle = Bundle(url: app), bundle.bundleIdentifier == id,
          let executable = bundle.executableURL else { throw SmokeFailure.unexpectedArtifact }
    guard NSRunningApplication.runningApplications(withBundleIdentifier: id).isEmpty else {
        throw SmokeFailure.otherInstance
    }
    let home = fileManager.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    try fileManager.createDirectory(at: home, withIntermediateDirectories: false)
    defer { try? fileManager.removeItem(at: home) }
    for attempt in 1...2 {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/sandbox-exec")
        process.arguments = ["-p", "(version 1)(allow default)(deny network-outbound (remote ip \"*:*\"))", executable.path]
        process.environment = ["HOME": home.path, "CFFIXED_USER_HOME": home.path, "PATH": "/usr/bin:/bin"]
        let start = ProcessInfo.processInfo.systemUptime
        try process.run()
        defer { if process.isRunning { process.terminate(); process.waitUntilExit() } }
        let pid = process.processIdentifier
        guard waitUntil(12, { !process.isRunning || visibleWindow(pid) }),
              process.isRunning, let app = NSRunningApplication(processIdentifier: pid) else {
            throw SmokeFailure.windowTimeout
        }
        let elapsed = Int((ProcessInfo.processInfo.systemUptime - start) * 1000)
        let data = home.appendingPathComponent("Library/Application Support/\(id)")
        guard !fileManager.fileExists(atPath: data.appendingPathComponent("kipivo.db").path),
              !fileManager.fileExists(atPath: data.appendingPathComponent("profiles").path) else {
            throw SmokeFailure.unexpectedWorkspace
        }
        guard app.terminate(), waitUntil(8, { !process.isRunning }) else { throw SmokeFailure.quitTimeout }
        guard process.terminationReason == .exit && process.terminationStatus == 0 else { throw SmokeFailure.failedExit }
        print("Launch \(attempt) showed a window in \(elapsed) ms and quit cleanly.")
    }
}

do {
    try smoke()
} catch {
    print("Native smoke failed (\(error))")
    exit(1)
}
