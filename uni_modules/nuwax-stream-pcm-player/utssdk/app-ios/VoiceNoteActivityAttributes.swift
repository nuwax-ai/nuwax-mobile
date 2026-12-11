//
//  录音 Live Activity 的内容定义。
//  同一份文件同时编进 App 侧（本 UTS 模块）和 Widget Extension
//  （nativeResources/ios/voice-note-live-activity），两处必须保持完全一致：
//  ActivityKit 按类型名匹配活动，拆开改字段会导致锁屏读不到状态。
//
import Foundation

#if canImport(ActivityKit)
import ActivityKit

@available(iOS 16.1, *)
public struct VoiceNoteActivityAttributes: ActivityAttributes {
    public struct ContentState: Codable, Hashable {
        /// 是否正在录音。false 表示用户暂停或通话打断。
        public var isRecording: Bool
        /// 正在录音时的本段起点。Widget 用 Text(startedAt, style: .timer) 让系统自己走字，
        /// 不需要 App 每秒推更新，也就没有横幅反复滑出的问题。
        public var startedAt: Date
        /// 暂停时已录的总时长（毫秒）。isRecording 为 false 时显示这个固定值。
        public var pausedElapsedMs: Int

        public init(isRecording: Bool, startedAt: Date, pausedElapsedMs: Int) {
            self.isRecording = isRecording
            self.startedAt = startedAt
            self.pausedElapsedMs = pausedElapsedMs
        }
    }

    public init() {}
}
#endif
