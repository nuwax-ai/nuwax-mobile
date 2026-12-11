//
//  录音退后台后的系统通知：已录时长、暂停/继续、结束。
//  按钮先入队，由录音引擎取走后走和面板相同的暂停、继续、结束。
//
import Foundation
import UIKit
import UserNotifications

public class VoiceNoteNotifyBridge: NSObject, UNUserNotificationCenterDelegate {
    private static let shared = VoiceNoteNotifyBridge()
    private static let noteId = "nuwax-voice-note"
    private static let pauseId = "nuwax.voice.pause"
    private static let resumeId = "nuwax.voice.resume"
    private static let finishId = "nuwax.voice.finish"
    private var previous: UNUserNotificationCenterDelegate?
    private var installed = false
    private var shownMode = ""
    private let queue = NSMutableArray()

    // UTS number 进 Swift 是 NSNumber；第二参也用 _，与同模块 initPlayer 一致。
    public func update(_ recording: Bool, _ elapsedMs: NSNumber) {
        // UTS 调用可能来自 JS 线程；applicationState 和发布状态都在主线程处理。
        onMain {
            self.install()
            self.updateOnMain(recording)
        }
    }

    public func hide() {
        onMain {
            self.clearNote()
        }
    }

    private func updateOnMain(_ recording: Bool) {
        let mode = recording ? "recording" : "paused"
        // 前台不投递：录音面板自己显示计时，系统通知在这里只会反复滑出横幅。
        // 退到后台后再补一条，用于暂停 / 继续 / 结束的快捷操作。
        if UIApplication.shared.applicationState == .active {
            if shownMode.count > 0 {
                clearNote()
            }
            return
        }
        // 只在录音 / 暂停切换时发布。iOS 替换已投递的同 identifier 通知会重新提醒，
        // 按秒替换就是每秒从顶部弹一次；计时改由 Live Activity 承担。
        if mode == shownMode {
            return
        }
        shownMode = mode
        let center = UNUserNotificationCenter.current()
        center.getNotificationSettings { settings in
            if settings.authorizationStatus == .notDetermined {
                center.requestAuthorization(options: [.alert, .sound]) { granted, _ in
                    if granted {
                        self.onMain {
                            self.publish(recording: recording)
                        }
                    }
                }
                return
            }
            if settings.authorizationStatus == .authorized || settings.authorizationStatus == .provisional {
                self.onMain {
                    self.publish(recording: recording)
                }
            }
        }
    }

    private func onMain(_ work: @escaping () -> Void) {
        if Thread.isMainThread {
            work()
        } else {
            DispatchQueue.main.sync(execute: work)
        }
    }

    private func clearNote() {
        shownMode = ""
        UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: [VoiceNoteNotifyBridge.noteId])
        UNUserNotificationCenter.current().removePendingNotificationRequests(withIdentifiers: [VoiceNoteNotifyBridge.noteId])
    }

    public func poll() -> String {
        objc_sync_enter(queue)
        defer { objc_sync_exit(queue) }
        if queue.count == 0 {
            return ""
        }
        let action = "\(queue[0])"
        queue.removeObject(at: 0)
        return action
    }

    private func install() {
        if installed {
            return
        }
        installed = true
        let pause = UNNotificationAction(identifier: VoiceNoteNotifyBridge.pauseId, title: "暂停", options: [])
        // 暂停后进程可能被挂起。继续和结束先把 App 唤醒，引擎才能接着执行。
        let resume = UNNotificationAction(identifier: VoiceNoteNotifyBridge.resumeId, title: "继续", options: [.foreground])
        let finish = UNNotificationAction(identifier: VoiceNoteNotifyBridge.finishId, title: "结束", options: [.foreground])
        let recording = UNNotificationCategory(
            identifier: "nuwax.voice.recording",
            actions: [pause, finish],
            intentIdentifiers: [],
            options: []
        )
        let paused = UNNotificationCategory(
            identifier: "nuwax.voice.paused",
            actions: [resume, finish],
            intentIdentifiers: [],
            options: []
        )
        let center = UNUserNotificationCenter.current()
        center.getNotificationCategories { existing in
            var next = existing
            next.insert(recording)
            next.insert(paused)
            center.setNotificationCategories(next)
        }
        if center.delegate !== self {
            previous = center.delegate
            center.delegate = self
        }
    }

    private func publish(recording: Bool) {
        // 权限检查是异步的，回调回来时可能已经回到前台；这时不再补投。
        guard UIApplication.shared.applicationState != .active else { return }
        let content = UNMutableNotificationContent()
        content.title = recording ? "正在录音" : "录音已暂停"
        // 通知内容不会再刷新，写死时长会很快过期；计时看锁屏 / 灵动岛的 Live Activity。
        content.body = recording ? "返回女娲可暂停或结束录音" : "返回女娲可继续录音"
        content.categoryIdentifier = recording ? "nuwax.voice.recording" : "nuwax.voice.paused"
        content.sound = nil
        content.threadIdentifier = VoiceNoteNotifyBridge.noteId
        let request = UNNotificationRequest(identifier: VoiceNoteNotifyBridge.noteId, content: content, trigger: nil)
        UNUserNotificationCenter.current().add(request, withCompletionHandler: nil)
    }

    private func enqueue(_ action: String) {
        objc_sync_enter(queue)
        queue.add(action)
        objc_sync_exit(queue)
    }

    public func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        didReceive response: UNNotificationResponse,
        withCompletionHandler completionHandler: @escaping () -> Void
    ) {
        let action = response.actionIdentifier
        if action == VoiceNoteNotifyBridge.pauseId {
            enqueue("pause")
            completionHandler()
            return
        }
        if action == VoiceNoteNotifyBridge.resumeId {
            enqueue("resume")
            completionHandler()
            return
        }
        if action == VoiceNoteNotifyBridge.finishId {
            enqueue("finish")
            completionHandler()
            return
        }
        if let previous = previous {
            previous.userNotificationCenter?(center, didReceive: response, withCompletionHandler: completionHandler)
            return
        }
        completionHandler()
    }

    public func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        willPresent notification: UNNotification,
        withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
    ) {
        if notification.request.identifier == VoiceNoteNotifyBridge.noteId {
            completionHandler([])
            return
        }
        if let previous = previous {
            previous.userNotificationCenter?(center, willPresent: notification, withCompletionHandler: completionHandler)
            return
        }
        completionHandler([])
    }
}
