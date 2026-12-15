// Check the packaged window and session lookup with an isolated home and Keychain stub.
import AppKit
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
    // HOME alone doesn't isolate the login keychain. Only acknowledge the
    // expected session lookup and simulate errSecItemNotFound.
    let stub = """
    #!/bin/sh
    [ "$1" = find-generic-password ] && [ "$2" = -s ] && [ "$3" = "\(id).account" ] || exit 1
    [ "$4" = -a ] && [ "$5" = "account/session/$EXPECTED_ORIGIN" ] || exit 1
    : > "$HOME/session-checked"
    exit 44
    """
    let security = home.appendingPathComponent("security")
    try stub.write(to: security, atomically: true, encoding: .utf8)
    try fileManager.setAttributes([.posixPermissions: 0o700], ofItemAtPath: security.path)
    let checked = home.appendingPathComponent("session-checked")
    for attempt in 1...2 {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/sandbox-exec")
        process.arguments = ["-p", "(version 1)(allow default)(deny network-outbound (remote ip \"*:*\"))", executable.path]
        let override = "https://override.example.invalid"
        var env = ["HOME": home.path, "CFFIXED_USER_HOME": home.path, "PATH": home.path,
                   "XDG_RUNTIME_DIR": home.path, "TMPDIR": home.path,
                   "EXPECTED_ORIGIN": packaged.hasSuffix("/") ? String(packaged.dropLast()) : packaged]
        if attempt == 2 {
            env["KIPIVO_ACCOUNT_URL"] = override
            env["EXPECTED_ORIGIN"] = override
        }
        process.environment = env
        let start = ProcessInfo.processInfo.systemUptime
        try process.run()
        defer { if process.isRunning { process.terminate(); process.waitUntilExit() } }
        let pid = process.processIdentifier
        guard waitUntil(12, { !process.isRunning || visibleWindow(pid) }),
              process.isRunning, let app = NSRunningApplication(processIdentifier: pid) else {
            throw SmokeFailure.windowTimeout
        }
        let elapsed = Int((ProcessInfo.processInfo.systemUptime - start) * 1000)
        guard waitUntil(8, { fileManager.fileExists(atPath: checked.path) }) else {
            throw SmokeFailure.sessionLookup
        }
        let data = home.appendingPathComponent("Library/Application Support/\(id)")
        guard !fileManager.fileExists(atPath: data.appendingPathComponent("kipivo.db").path),
              !fileManager.fileExists(atPath: data.appendingPathComponent("profiles").path) else {
            throw SmokeFailure.unexpectedWorkspace
        }
        guard app.terminate(), waitUntil(8, { !process.isRunning }) else { throw SmokeFailure.quitTimeout }
        guard process.terminationReason == .exit && process.terminationStatus == 0 else { throw SmokeFailure.failedExit }
        try fileManager.removeItem(at: checked)
        print("Launch \(attempt) showed a window in \(elapsed) ms, checked the session and quit cleanly.")
    }
}

do {
    try smoke()
} catch {
    print("Native smoke failed (\(error))")
    exit(1)
}
