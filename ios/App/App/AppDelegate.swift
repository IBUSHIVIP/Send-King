import UIKit
import Capacitor

class AppDelegate: NSObject, UIApplicationDelegate {
    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        writeDeviceInfo()
        return true
    }

    /// 写入系统设备名（Documents/device-info.json），供内嵌 Node 运行时首次启动读取。
    /// iOS 16+ 未申请 user-assigned-device-name 权限时 UIDevice.name 可能只返回 "iPhone"，
    /// 此时优先用本机 hostName（如用户自定义的设备名），最后回退到设备型号。
    private func writeDeviceInfo() {
        let deviceName = UIDevice.current.name.trimmingCharacters(in: .whitespacesAndNewlines)
        let hostName = ProcessInfo.processInfo.hostName
            .replacingOccurrences(of: ".local", with: "")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        var resolved = deviceName
        let generic = ["", "iphone", "ipad", "ipod touch"]
        if generic.contains(resolved.lowercased()) {
            if !hostName.isEmpty && hostName.lowercased() != "localhost" {
                resolved = hostName
            } else {
                resolved = UIDevice.current.model
            }
        }
        if resolved.isEmpty { resolved = UIDevice.current.model }
        if resolved.count > 32 { resolved = String(resolved.prefix(32)) }
        guard let dir = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first else { return }
        let url = dir.appendingPathComponent("device-info.json")
        let payload: [String: Any] = ["name": resolved, "platform": "ios"]
        if let data = try? JSONSerialization.data(withJSONObject: payload, options: []) {
            try? data.write(to: url, options: .atomic)
        }
    }

    func application(
        _ application: UIApplication,
        configurationForConnecting connectingSceneSession: UISceneSession,
        options: UIScene.ConnectionOptions
    ) -> UISceneConfiguration {
        let configuration = UISceneConfiguration(name: nil, sessionRole: connectingSceneSession.role)
        configuration.delegateClass = SceneDelegate.self
        return configuration
    }

    func application(
        _ application: UIApplication,
        supportedInterfaceOrientationsFor window: UIWindow?
    ) -> UIInterfaceOrientationMask {
        ApplicationDelegateProxy.shared.application(application, supportedInterfaceOrientationsFor: window)
    }
}
