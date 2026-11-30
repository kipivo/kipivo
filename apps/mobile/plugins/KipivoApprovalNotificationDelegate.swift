import ExpoNotifications
import Foundation
import Security
import UIKit
import UserNotifications

private final class KipivoApprovalNotificationDelegate: NotificationDelegate {
  static let shared = KipivoApprovalNotificationDelegate()

  func install() {
    NotificationCenterManager.shared.addDelegate(self)
  }

  func didReceive(_ response: UNNotificationResponse, completionHandler: @escaping () -> Void) -> Bool {
    let action = response.actionIdentifier
    let content = response.notification.request.content
    guard content.categoryIdentifier == "kipivo-approval",
      let decision = ["kipivo-approve": "approve", "kipivo-reject": "reject"][action],
      let info = (content.userInfo["body"] as? [String: Any]) ??
        (content.userInfo["data"] as? [String: Any]) ?? (content.userInfo as? [String: Any]),
      let approvalId = info["approvalId"] as? String,
      info["type"] as? String == "approval.requested",
      UUID(uuidString: approvalId) != nil
    else { return false }
    Task { @MainActor in
      let app = UIApplication.shared
      let task = app.beginBackgroundTask(withName: "Kipivo approval")
      defer { if task != .invalid { app.endBackgroundTask(task) } }
      await submit(approvalId: approvalId, decision: decision)
    }
    return true
  }

  private func submit(approvalId: String, decision: String) async {
    guard let origin = Bundle.main.object(forInfoDictionaryKey: "KipivoApprovalOrigin") as? String,
      let url = URL(string: origin + "/rpc/approvals/quickDecide"), url.scheme == "https",
      let token = session(origin: origin)
    else { return }
    var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 8)
    request.httpMethod = "POST"
    request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization")
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.httpBody = try? JSONSerialization.data(withJSONObject: [
      "json": ["approvalId": approvalId, "decision": decision]
    ])
    let session = URLSession(configuration: .ephemeral, delegate: NoRedirect(), delegateQueue: nil)
    defer { session.finishTasksAndInvalidate() }
    _ = try? await session.data(for: request)
  }

  private func session(origin: String) -> String? {
    let allowed = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789.-")
    let key = "kipivo.session." + origin.unicodeScalars.map {
      allowed.contains($0) ? String($0) : "_\($0.value)_"
    }.joined()
    let encoded = Data(key.utf8)
    let query: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: "app:no-auth",
      kSecAttrGeneric as String: encoded,
      kSecAttrAccount as String: encoded,
      kSecReturnData as String: true,
      kSecMatchLimit as String: kSecMatchLimitOne
    ]
    var result: CFTypeRef?
    guard SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess, let data = result as? Data else { return nil }
    return String(data: data, encoding: .utf8)
  }
}

private final class NoRedirect: NSObject, URLSessionTaskDelegate {
  func urlSession(
    _ session: URLSession,
    task: URLSessionTask,
    willPerformHTTPRedirection response: HTTPURLResponse,
    newRequest request: URLRequest,
    completionHandler: @escaping (URLRequest?) -> Void
  ) {
    completionHandler(nil)
  }
}
