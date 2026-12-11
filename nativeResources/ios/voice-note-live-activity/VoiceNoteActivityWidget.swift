//
//  录音 Live Activity 的 Widget Extension（锁屏卡片 + 灵动岛）。
//
//  和 App 侧（uni_modules/nuwax-stream-pcm-player/utssdk/app-ios/
//  VoiceNoteActivityAttributes.swift）共用同一个 VoiceNoteActivityAttributes，
//  两份定义必须保持一致。计时不在 App 里每秒推更新，而是用
//  Text(startedAt, style: .timer) 交给系统走字。
//
import ActivityKit
import SwiftUI
import WidgetKit

/// 品牌红，和录音面板的强调色 #e24b4b 一致。
private let recordingRed = Color(red: 0.886, green: 0.294, blue: 0.294)

private func elapsedText(_ milliseconds: Int) -> String {
    let total = max(milliseconds, 0) / 1000
    return String(format: "%02d:%02d:%02d", total / 3600, (total % 3600) / 60, total % 60)
}

@available(iOS 16.1, *)
private struct VoiceNoteTimerText: View {
    let state: VoiceNoteActivityAttributes.ContentState

    var body: some View {
        Group {
            if state.isRecording {
                Text(state.startedAt, style: .timer)
            } else {
                Text(elapsedText(state.pausedElapsedMs))
            }
        }
        .font(.system(size: 15, weight: .semibold, design: .rounded))
        .monospacedDigit()
        .foregroundStyle(state.isRecording ? recordingRed : Color.secondary)
    }
}

@available(iOS 16.1, *)
private struct VoiceNoteLockScreenView: View {
    let state: VoiceNoteActivityAttributes.ContentState

    var body: some View {
        HStack(spacing: 12) {
            ZStack {
                Circle().fill(recordingRed.opacity(0.14))
                Image(systemName: "mic.fill")
                    .font(.system(size: 15, weight: .semibold))
                    .foregroundStyle(recordingRed)
            }
            .frame(width: 36, height: 36)

            VStack(alignment: .leading, spacing: 2) {
                Text(state.isRecording ? "正在录音" : "录音已暂停")
                    .font(.system(size: 15, weight: .semibold))
                Text(state.isRecording ? "回到女娲可暂停或结束" : "回到女娲可继续录音")
                    .font(.system(size: 12))
                    .foregroundStyle(.secondary)
            }

            Spacer(minLength: 8)

            VoiceNoteTimerText(state: state)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
    }
}

@available(iOS 16.1, *)
struct VoiceNoteActivityWidget: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: VoiceNoteActivityAttributes.self) { context in
            VoiceNoteLockScreenView(state: context.state)
                .activityBackgroundTint(Color(uiColor: .secondarySystemBackground))
                .activitySystemActionForegroundColor(recordingRed)
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    Image(systemName: "mic.fill")
                        .font(.system(size: 15, weight: .semibold))
                        .foregroundStyle(recordingRed)
                        .padding(.leading, 8)
                }
                DynamicIslandExpandedRegion(.trailing) {
                    VoiceNoteTimerText(state: context.state)
                        .padding(.trailing, 8)
                }
                DynamicIslandExpandedRegion(.bottom) {
                    Text(context.state.isRecording ? "正在录音" : "录音已暂停")
                        .font(.system(size: 13, weight: .medium))
                        .foregroundStyle(.secondary)
                }
            } compactLeading: {
                Image(systemName: "mic.fill")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(recordingRed)
            } compactTrailing: {
                VoiceNoteTimerText(state: context.state)
            } minimal: {
                Image(systemName: "mic.fill")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(recordingRed)
            }
            .keylineTint(recordingRed)
        }
    }
}

@main
struct VoiceNoteActivityWidgetBundle: WidgetBundle {
    var body: some Widget {
        VoiceNoteActivityWidget()
    }
}
