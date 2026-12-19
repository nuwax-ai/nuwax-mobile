//
//  录音 Live Activity：退后台后在锁屏 / 灵动岛显示录音状态与计时。
//
//  iOS 的本地通知没有「原地改内容」的能力：同一个 identifier 重新 add 会重新提醒
//  （见 UNNotificationRequest.identifier 文档），每秒刷新就变成横幅每秒从顶部滑出。
//  所以计时改由 Live Activity 承载：只在本段开始、暂停、继续、结束时各更新一次，
//  走字交给系统按 startedAt 自己刷新，App 不再每秒推内容。
//
//  只负责 Live Activity；后台控制条（暂停 / 继续 / 结束）仍在 VoiceNoteNotifyBridge。
//
import Foundation
import UIKit

#if canImport(ActivityKit)
import ActivityKit
#endif

public class VoiceNoteLiveActivityBridge: NSObject {
    private var activity: Any?

    public override init() {
        super.init()
        #if canImport(ActivityKit)
        if #available(iOS 16.2, *) {
            // 上次进程被强杀或被杀时，锁屏上可能还挂着一条计时。
            // 启动先收掉；真在录的会话会由引擎的下一拍重新创建。
            onMain {
                self.endLiveActivity()
            }
        }
        #endif
    }

    /// recording 为真表示正在录，elapsedMs 是本次录音已录总时长（毫秒）。
    /// 同一录音状态下重复调用直接忽略；状态变化才推一次新内容。
    public func update(_ recording: Bool, _ elapsedMs: NSNumber) {
        #if canImport(ActivityKit)
        if #available(iOS 16.2, *) {
            let ms = max(elapsedMs.intValue, 0)
            onMain {
                self.updateLiveActivity(recording: recording, elapsedMs: ms)
            }
        }
        #endif
    }

    /// 录音结束（完成 / 放弃）后收起。暂停不收起，锁屏上保持「录音已暂停」。
    public func end() {
        #if canImport(ActivityKit)
        if #available(iOS 16.2, *) {
            onMain {
                self.endLiveActivity()
            }
        }
        #endif
    }

    /// UTS 调用可能来自 JS 线程；UIApplication 和 ActivityKit 的状态都放在主线程处理。
    private func onMain(_ work: @escaping () -> Void) {
        if Thread.isMainThread {
            work()
        } else {
            DispatchQueue.main.sync(execute: work)
        }
    }

    #if canImport(ActivityKit)
    @available(iOS 16.2, *)
    private func contentState(recording: Bool, elapsedMs: Int) -> ActivityContent<VoiceNoteActivityAttributes.ContentState> {
        let state = VoiceNoteActivityAttributes.ContentState(
            isRecording: recording,
            startedAt: Date(timeIntervalSinceNow: -Double(elapsedMs) / 1000.0),
            pausedElapsedMs: elapsedMs
        )
        return ActivityContent(state: state, staleDate: nil)
    }

    @available(iOS 16.2, *)
    private func updateLiveActivity(recording: Bool, elapsedMs: Int) {
        let content = contentState(recording: recording, elapsedMs: elapsedMs)
        if let current = activity as? Activity<VoiceNoteActivityAttributes> {
            // 走字由系统完成，同状态下无需再推；暂停/继续切换才更新内容。
            if current.content.state.isRecording == recording {
                return
            }
            Task {
                await current.update(content)
            }
            return
        }
        // 进程重启后活动可能还在（强杀、系统回收）。认领一条并立刻按当前状态纠正，
        // 多出来的重复活动直接收掉。
        let leftover = Activity<VoiceNoteActivityAttributes>.activities
        if let kept = leftover.first {
            activity = kept
            for extra in leftover.dropFirst() {
                Task {
                    await extra.end(nil, dismissalPolicy: .immediate)
                }
            }
            Task {
                await kept.update(content)
            }
            return
        }
        // Live Activity 只能在 App 前台创建（后台启动需要推送，本项目不用）。
        // 用户关闭了 Live Activity 时直接跳过，后台通知仍照常工作。
        guard UIApplication.shared.applicationState == .active,
              ActivityAuthorizationInfo().areActivitiesEnabled else {
            return
        }
        do {
            activity = try Activity.request(
                attributes: VoiceNoteActivityAttributes(),
                content: content
            )
        } catch {
            activity = nil
            NSLog("[voice-note] live activity start failed: \(error)")
        }
    }

    @available(iOS 16.2, *)
    private func endLiveActivity() {
        activity = nil
        let running = Activity<VoiceNoteActivityAttributes>.activities
        Task {
            for item in running {
                await item.end(nil, dismissalPolicy: .immediate)
            }
        }
    }
    #endif
}
