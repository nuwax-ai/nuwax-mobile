import UIKit

/// Home 上滑被系统接管后，uni 视图上可能仍有 failed 且带旧触点的手势。
/// 只在同一场景真正进过后台、即将再次接收触摸时处理，不打断前台手势。
public final class NuwaxGestureResume: NSObject {
    private static let shared = NuwaxGestureResume()
    private let suspended = NSHashTable<UIWindowScene>.weakObjects()
    private var report: ((String) -> Void)?

    public static func install(_ report: @escaping (String) -> Void) {
        DispatchQueue.main.async {
            let observer = shared
            guard observer.report == nil else { return }
            observer.report = report
            let center = NotificationCenter.default
            center.addObserver(observer, selector: #selector(background(_:)),
                               name: UIScene.didEnterBackgroundNotification, object: nil)
            center.addObserver(observer, selector: #selector(foreground(_:)),
                               name: UIScene.willEnterForegroundNotification, object: nil)
        }
    }

    @objc private func background(_ event: Notification) {
        if let scene = event.object as? UIWindowScene { suspended.add(scene) }
    }

    @objc private func foreground(_ event: Notification) {
        guard let scene = event.object as? UIWindowScene, suspended.contains(scene) else { return }
        suspended.remove(scene)
        var panCount = 0, touchCount = 0, remaining = 0
        for window in scene.windows where window.isKeyWindow {
            guard let root = window.rootViewController?.viewIfLoaded else { continue }
            var pending = [root]
            while let view = pending.popLast() {
                guard !view.isHidden else { continue }
                pending.append(contentsOf: view.subviews)
                for gesture in view.gestureRecognizers ?? [] {
                    guard let kind = Self.interrupted(gesture) else { continue }
                    gesture.isEnabled = false
                    gesture.isEnabled = true
                    if kind == .scroll { panCount += 1 } else { touchCount += 1 }
                    if Self.interrupted(gesture) != nil { remaining += 1 }
                }
            }
        }
        report?("pan=\(panCount) touch=\(touchCount) remaining=\(remaining)")
    }

    enum Kind { case scroll, touch }

    static func interrupted(_ gesture: UIGestureRecognizer) -> Kind? {
        guard gesture.isEnabled, gesture.state == .failed || gesture.state == .cancelled,
              let delegate = gesture.delegate else { return nil }
        // 限定到真机上核对过的 uni 组件。系统窗口、侧滑返回、输入框、WebView 均不接管。
        switch NSStringFromClass(type(of: delegate)) {
        case "DCloudUniappRuntime.UniScrollerComponentView":
            guard let scroll = gesture.view as? UIScrollView, scroll.isScrollEnabled,
                  gesture === scroll.panGestureRecognizer else { return nil }
            return .scroll
        case "DCloudUniappRuntime.UniViewComponent":
            guard gesture.numberOfTouches > 0,
                  gesture is UITapGestureRecognizer || gesture is UILongPressGestureRecognizer else { return nil }
            return .touch
        default:
            return nil
        }
    }
}
