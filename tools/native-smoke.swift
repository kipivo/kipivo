// Check the packaged window and account recovery in an isolated home.
import AppKit
import CryptoKit
import Foundation

enum SmokeFailure: Error {
    case unexpectedArtifact, windowTimeout, quitTimeout, failedExit, unexpectedWorkspace, sessionLookup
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
    let id = "com.kipivo.desktop"
    let fileManager = FileManager.default
    let root = URL(fileURLWithPath: fileManager.currentDirectoryPath)
    let app = root.appendingPathComponent("apps/desktop/build/darwin-\(CommandLine.arguments.dropFirst().first ?? "arm64")/Kipivo.app")
    guard let bundle = Bundle(url: app), bundle.bundleIdentifier == id,
          let executable = bundle.executableURL else { throw SmokeFailure.unexpectedArtifact }
    // A short private XDG runtime directory isolates MyGo's instance socket
    // from the installed app even when both have the same bundle identifier.
    let home = URL(fileURLWithPath: "/private/tmp").appendingPathComponent(UUID().uuidString)
    try fileManager.createDirectory(at: home, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
    let packaged = ProcessInfo.processInfo.environment["KIPIVO_BUILD_ACCOUNT_URL"] ?? "http://127.0.0.1:3001"
    defer { try? fileManager.removeItem(at: home) }
    // The app calls Security.framework directly. A private credentials directory
    // selects the dedicated backend. Its missing file must leave the app locked
    // without ever querying the login keychain.
    let data = home.appendingPathComponent("Library/Application Support/\(id)")
    try fileManager.createDirectory(at: data.appendingPathComponent("credentials"),
                                    withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
    let account = data.appendingPathComponent("account")
    try fileManager.createDirectory(at: account, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
    let override = "https://override.example.invalid"
    for attempt in 1...3 {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/sandbox-exec")
        process.arguments = ["-p", "(version 1)(allow default)(deny network-outbound (remote ip \"*:*\"))", executable.path]
        var env = ["HOME": home.path, "CFFIXED_USER_HOME": home.path, "PATH": home.path,
                   "XDG_RUNTIME_DIR": home.path, "TMPDIR": home.path]
        if attempt > 1 {
            env["KIPIVO_ACCOUNT_URL"] = override
        }
        process.environment = env
        // Only the expected origin can see this incomplete sign-out. Check the
        // packaged origin, then the override, then a real failed Keychain read.
        let origin = env["KIPIVO_ACCOUNT_URL"] ?? (packaged.hasSuffix("/") ? String(packaged.dropLast()) : packaged)
        let digest = SHA256.hash(data: Data(origin.utf8)).map { String(format: "%02x", $0) }.joined()
        let marker = account.appendingPathComponent("signout-\(digest)")
        let pending = attempt < 3
        if pending { try Data().write(to: marker) }
        let expected = pending ? "account credential cleanup pending, session restore paused"
                               : "account credential storage unavailable, workspace locked"
        let diagnostic = home.appendingPathComponent("startup-\(attempt).log")
        try Data().write(to: diagnostic)
        let output = try FileHandle(forWritingTo: diagnostic)
        defer { try? output.close() }
        process.standardError = output
        let start = ProcessInfo.processInfo.systemUptime
        try process.run()
        defer { if process.isRunning { process.terminate(); process.waitUntilExit() } }
        let pid = process.processIdentifier
        guard waitUntil(12, { !process.isRunning || visibleWindow(pid) }),
              process.isRunning, let app = NSRunningApplication(processIdentifier: pid) else {
            throw SmokeFailure.windowTimeout
        }
        let elapsed = Int((ProcessInfo.processInfo.systemUptime - start) * 1000)
        guard waitUntil(8, {
            (try? String(contentsOf: diagnostic, encoding: .utf8))?.contains(expected) == true
        }) else {
            throw SmokeFailure.sessionLookup
        }
        guard !fileManager.fileExists(atPath: data.appendingPathComponent("kipivo.db").path),
              !fileManager.fileExists(atPath: data.appendingPathComponent("profiles").path) else {
            throw SmokeFailure.unexpectedWorkspace
        }
        guard app.terminate(), waitUntil(8, { !process.isRunning }) else { throw SmokeFailure.quitTimeout }
        guard process.terminationReason == .exit && process.terminationStatus == 0 else { throw SmokeFailure.failedExit }
        if pending { try fileManager.removeItem(at: marker) }
        print("Launch \(attempt) showed a window in \(elapsed) ms, kept the workspace locked and quit cleanly.")
    }
}

do {
    try smoke()
} catch {
    print("Native smoke failed (\(error))")
    exit(1)
}
