//
//  录音退后台后的系统通知：已录时长、暂停/继续、结束。
//  按钮先入队，由录音引擎取走后走和面板相同的暂停、继续、结束。
//
import Foundation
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
    private var shownElapsed = -1
    private let queue = NSMutableArray()

    // UTS number 进 Swift 是 NSNumber；第二参也用 _，与同模块 initPlayer 一致。
    public func update(_ recording: Bool, _ elapsedMs: NSNumber) {
        install()
        let ms = elapsedMs.intValue
        let mode = recording ? "recording" : "paused"
        let second = ms / 1000
        let shownSecond = shownElapsed >= 0 ? shownElapsed / 1000 : -1
        if mode == shownMode && second == shownSecond {
            return
        }
        shownMode = mode
        shownElapsed = ms
        let center = UNUserNotificationCenter.current()
        center.getNotificationSettings { settings in
            if settings.authorizationStatus == .notDetermined {
                center.requestAuthorization(options: [.alert, .sound]) { granted, _ in
                    if granted {
                        self.publish(recording: recording, elapsedMs: ms)
                    }
                }
                return
            }
            if settings.authorizationStatus == .authorized || settings.authorizationStatus == .provisional {
                self.publish(recording: recording, elapsedMs: ms)
            }
        }
    }

    public func hide() {
        shownMode = ""
        shownElapsed = -1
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

    private func publish(recording: Bool, elapsedMs: Int) {
        let content = UNMutableNotificationContent()
        content.title = recording ? "正在录音" : "录音已暂停"
        content.body = Self.formatElapsed(elapsedMs)
        content.categoryIdentifier = recording ? "nuwax.voice.recording" : "nuwax.voice.paused"
        content.sound = nil
        content.threadIdentifier = VoiceNoteNotifyBridge.noteId
        let request = UNNotificationRequest(identifier: VoiceNoteNotifyBridge.noteId, content: content, trigger: nil)
        UNUserNotificationCenter.current().add(request, withCompletionHandler: nil)
    }

    private static func formatElapsed(_ elapsedMs: Int) -> String {
        let total = elapsedMs > 0 ? elapsedMs / 1000 : 0
        let hour = total / 3600
        let minute = (total % 3600) / 60
        let second = total % 60
        return String(format: "%02d:%02d:%02d", hour, minute, second)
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
