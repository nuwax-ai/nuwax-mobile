//
//  伙伴页录音。AVAudioRecorder 直接写 m4a。
//  AVAudioEngine 在 start 前采样率经常是 0，AVAudioFile 用 16 kHz AAC 创建文件也会失败，
//  这两种都会让开始录音立刻返回空路径。系统录音器会自己封口，文件里有音频数据。
//  segmentKey 格式：localId|index。单字符串跨桥，避免多参数转换失败。
//
import AVFoundation
import Foundation
import UIKit

public class VoiceNoteM4aBridge {
    private var recorder: AVAudioRecorder?
    private var lastClosedDurationMs: Int = 0
    private var currentPath = ""
    private var lastError = ""
    private var interruptObserver: NSObjectProtocol?
    private var interruptHold = false
    private var interruptBeganAt = Date()
    private var pendingEvents: [String] = []
    private var ignoreBeganUntil = Date()
    /// 用户自己点的暂停。这种停止不能当成电话打断，否则挂断后又会自动录。
    private var userPaused = false
    private var resumeNotBefore = Date()
    /// 中断后仍有录音待恢复。
    private var keepAliveForInterrupt = false
    private var silencePlayer: AVAudioPlayer?
    private var silenceTimer: Timer?
    /// 当前这段的编号。挂断后原生自己开下一段时用来生成不重复的文件名。
    private var segmentLocalId = ""
    private var segmentIndexName = ""
    /// 同一次挂断只使用一个文件名，失败重试时不另起一堆空文件。
    private var resumeKey = ""
    private var wakeTask: UIBackgroundTaskIdentifier = .invalid
    /// 自己激活会话时会再收到一次 began。这段时间内不能把刚开的下一段又封掉。
    private var suppressBeganUntil = Date()
    /// 后台只有收到系统音频中断结束通知才能尝试续录。
    private var interruptEnded = false
    /// 中断发生时保留这一段。短暂的响铃结束后原录音器可以继续写。
    private var suspectStartedAt: Date?
    /// 其他音频停止并允许尝试续录后，等路由稳定再激活录音会话。
    private var micFreeSince: Date?
    private var activatingSession = false
    private var watchTimer: Timer?
    private var activeObserver: NSObjectProtocol?
    private var terminateObserver: NSObjectProtocol?
    private var routeObserver: NSObjectProtocol?
    /// 接通时先准备好下一段。挂断后在后台只调用 record()，避免重新创建录音器被系统拒绝。
    private var armedRecorder: AVAudioRecorder?
    private var armedPath = ""
    private static weak var activeBridge: VoiceNoteM4aBridge?

    public init() {
        VoiceNoteM4aBridge.activeBridge = self
        let center = NotificationCenter.default
        // 录音中划掉进程时，JS 的 onExit 经常来不及把 stop() 跑完。这里在进程退出前同步封口。
        terminateObserver = center.addObserver(
            forName: UIApplication.willTerminateNotification,
            object: nil,
            queue: nil
        ) { _ in
            VoiceNoteM4aBridge.stopForTermination()
        }
        interruptObserver = center.addObserver(
            forName: AVAudioSession.interruptionNotification,
            object: AVAudioSession.sharedInstance(),
            queue: nil
        ) { [weak self] notification in
            self?.handleInterruption(notification)
        }
        routeObserver = center.addObserver(
            forName: AVAudioSession.routeChangeNotification,
            object: AVAudioSession.sharedInstance(),
            queue: nil
        ) { [weak self] _ in
            self?.handleRouteChange()
        }
        UIApplication.shared.beginReceivingRemoteControlEvents()
        activeObserver = center.addObserver(
            forName: UIApplication.didBecomeActiveNotification,
            object: nil,
            queue: nil
        ) { [weak self] _ in
            self?.noteBecameActive()
        }
    }

    deinit {
        if let observer = interruptObserver {
            NotificationCenter.default.removeObserver(observer)
        }
        if let observer = terminateObserver {
            NotificationCenter.default.removeObserver(observer)
        }
        if let observer = routeObserver {
            NotificationCenter.default.removeObserver(observer)
        }
        if let observer = activeObserver {
            NotificationCenter.default.removeObserver(observer)
        }
        stopSilence()
        watchTimer?.invalidate()
        if VoiceNoteM4aBridge.activeBridge === self {
            VoiceNoteM4aBridge.activeBridge = nil
        }
    }

    /// 进程被划掉时同步 stop()，把 moov 写进正在录的 m4a。必须在主线程，且不能再派发一次主线程。
    private static func stopForTermination() {
        guard let bridge = activeBridge else {
            return
        }
        let finish = {
            _ = bridge.closeRecorder()
        }
        if Thread.isMainThread {
            finish()
        } else {
            DispatchQueue.main.sync(execute: finish)
        }
    }

    public func startSegment(_ segmentKey: String) -> String {
        return onMain {
            self.startSegmentOnMain(segmentKey)
        }
    }

    /// 封上当前 m4a，立刻打开下一段。
    public func rotateSegment(_ segmentKey: String) -> String {
        return onMain {
            guard let path = self.preparePath(segmentKey) else {
                self.lastError = "录音路径无效"
                return ""
            }
            self.closeRecorder()
            if self.openRecorder(path) {
                return path
            }
            return ""
        }
    }

    /// AVAudioRecorder 只能在主线程创建和开始。从后台线程调用时 record() 会直接返回失败。
    private func onMain(_ work: () -> String) -> String {
        if Thread.isMainThread {
            return work()
        }
        var opened = ""
        DispatchQueue.main.sync {
            opened = work()
        }
        return opened
    }

    private func startSegmentOnMain(_ segmentKey: String) -> String {
        lastError = ""
        if interruptHold {
            lastError = "音频仍被占用"
            return ""
        }
        if let recorder = recorder, recorder.isRecording, !currentPath.isEmpty {
            return currentPath
        }
        let session = AVAudioSession.sharedInstance()
        if session.recordPermission == .denied {
            lastError = "没有麦克风权限"
            return ""
        }
        guard let path = preparePath(segmentKey) else {
            lastError = "录音路径无效"
            return ""
        }
        ignoreBeganUntil = Date().addingTimeInterval(1.5)
        guard activateSession() else {
            return ""
        }
        if openRecorder(path) {
            userPaused = false
            startSilence()
            return path
        }
        // 第一次 record() 失败后，重新激活会话，再用去掉码率的参数试一次。
        guard activateSession() else {
            return ""
        }
        if openRecorder(path) {
            userPaused = false
            startSilence()
            return path
        }
        return ""
    }

    public func pauseSegment() -> String {
        return onMain {
            // 先挡住挂断后的自动续录。文件已经被残留的打断通知关掉时，也要让页面退出录音态。
            self.userPaused = true
            self.interruptHold = false
            self.interruptEnded = false
            self.keepAliveForInterrupt = false
            self.pendingEvents.removeAll()
            self.clearInterruptionWatch()
            self.endWake()
            self.stopSilence()
            // 用户暂停只停采集。不能在这里封口：挂断后续上的文件只有几秒，
            // 封口会用这段 currentTime 盖掉页面上已经走着的总时长。
            if let recorder = self.recorder, recorder.isRecording {
                recorder.pause()
            }
            return "1"
        }
    }

    public func resumeSegment() -> String {
        return onMain {
            guard let recorder = self.recorder else {
                self.lastError = "录音器不存在"
                return "0"
            }
            if Date() < self.resumeNotBefore || self.otherAudioBusy() {
                self.lastError = "音频仍被占用"
                return "0"
            }
            // 电话挂断后会话是停用的，要先激活再继续写同一个文件。
            if recorder.isRecording || (self.activateSession() && recorder.record()) {
                self.userPaused = false
                self.interruptHold = false
                self.pendingEvents.removeAll()
                return "1"
            }
            self.resumeNotBefore = Date().addingTimeInterval(1.5)
            self.lastError = "继续录音失败"
            return "0"
        }
    }

    public func stopSegment() -> String {
        return onMain {
            self.userPaused = false
            self.interruptHold = false
            self.interruptEnded = false
            self.keepAliveForInterrupt = false
            self.pendingEvents.removeAll()
            self.discardArmedRecorder()
            self.resumeKey = ""
            self.clearInterruptionWatch()
            self.endWake()
            self.stopSilence()
            return self.closeRecorder()
        }
    }

    /// 电话或第三方语音打断。正在写的下一段不能再关。已经停掉的文件只补一次封口。
    public func sealForInterruption() -> String {
        return onMain {
            if self.userPaused || self.recorder?.isRecording == true {
                return "1"
            }
            self.keepAliveForInterrupt = true
            self.startSilence()
            return self.closeRecorder()
        }
    }

    /// 原生在挂断后已经开好的文件。页面轮询停住时用它接着录，避免再开一个。
    public func currentRecordingPath() -> String {
        if let recorder = recorder, recorder.isRecording {
            return currentPath
        }
        return ""
    }

    /// 下一段已经录了多久。页面恢复计时时从这里接着走，不把通话那一段算进去。
    public func currentRecordingElapsedMs() -> String {
        guard let recorder = recorder, recorder.isRecording else {
            return "0"
        }
        return String(max(Int(recorder.currentTime * 1000), 0))
    }

    /// 进程被杀掉后，给没有 moov 的 m4a 补封口。已经封口的文件原样返回成功。
    public func sealFile(_ path: String) -> String {
        return VoiceNoteM4aSeal.sealFile(path)
    }

    public func takeClosedDurationMs() -> String {
        let duration = String(lastClosedDurationMs)
        lastClosedDurationMs = 0
        return duration
    }

    public func takeLastError() -> String {
        return lastError
    }

    /// 来电、微信语音、飞书语音等抢走音频会话。返回一次 "began" 或 "ended"，读完即清。
    /// 如果没收到中断结束通知，回到前台时再尝试恢复录音。
    public func takeInterruption() -> String {
        return onMain {
            self.watchInterruptedAudio()
            if self.pendingEvents.isEmpty {
                return ""
            }
            let event = self.pendingEvents.removeFirst()
            if event == "began" {
                let ms = Int(self.interruptBeganAt.timeIntervalSince1970 * 1000)
                return "began|\(ms)"
            }
            return event
        }
    }

    /// 最近一小段输入的音量，0 到 100。面板用来画左侧音波。
    public func takeLevel() -> String {
        guard let recorder = recorder, recorder.isRecording else {
            return "-1"
        }
        if !recorder.isMeteringEnabled {
            recorder.isMeteringEnabled = true
        }
        recorder.updateMeters()
        let db = recorder.averagePower(forChannel: 0)
        // -160 是没有采样。这时不是安静，不能画成 6px 往左滑。
        if db <= -120 {
            return "-1"
        }
        var level = Int((db + 50) / 50 * 100)
        if level < 0 {
            level = 0
        }
        if level > 100 {
            level = 100
        }
        return String(level)
    }

    private func noteBecameActive() {
        onMainVoid {
            self.watchInterruptedAudio()
        }
    }

    private func onMainVoid(_ work: @escaping () -> Void) {
        if Thread.isMainThread {
            work()
        } else {
            DispatchQueue.main.sync(execute: work)
        }
    }

    /// 联调日志：打断、前后台、恢复每一步都打印原生状态。真机复现时看 HBuilderX logcat 里的 [voice-note]。
    private func logState(_ tag: String) {
        let state = UIApplication.shared.applicationState
        let app = state == .active ? "active" : (state == .background ? "background" : "inactive")
        let recording = recorder?.isRecording == true ? "1" : "0"
        let path = currentPath.isEmpty ? "-" : (currentPath as NSString).lastPathComponent
        NSLog(
            "[voice-note] \(tag) app=\(app) hold=\(interruptHold) ended=\(interruptEnded) userPaused=\(userPaused) recording=\(recording) other=\(otherAudioBusy()) path=\(path)"
        )
    }

    private func handleInterruption(_ notification: Notification) {
        // 必须在这次通知里做完。再丢到下一轮主线程的话，飞书切到后台后进程会被挂起，暂停和恢复都要等回到页面。
        if Thread.isMainThread {
            applyInterruption(notification)
            return
        }
        DispatchQueue.main.sync {
            self.applyInterruption(notification)
        }
    }

    private func applyInterruption(_ notification: Notification) {
        guard !userPaused, !activatingSession,
              let info = notification.userInfo,
              let typeRaw = info[AVAudioSessionInterruptionTypeKey] as? UInt,
              let type = AVAudioSession.InterruptionType(rawValue: typeRaw) else {
            return
        }
        if type == .began {
            guard Date() >= suppressBeganUntil || recorder?.isRecording != true else {
                return
            }
            interruptEnded = false
            micFreeSince = nil
            if !interruptHold {
                noteInterruptedRecorder()
            }
            logState("audio interruption began")
            return
        }
        if recorder?.isRecording == false {
            noteInterruptedRecorder()
        }
        guard interruptHold || suspectStartedAt != nil else {
            return
        }
        interruptEnded = true
        logState("audio interruption ended")
        if interruptHold {
            resumeRecordingAfterInterrupt()
        } else if continueSameFile() {
            interruptEnded = false
            clearInterruptionWatch()
            endWake()
        }
    }

    private func handleRouteChange() {
        onMainVoid {
            self.watchInterruptedAudio()
        }
    }

    private func otherAudioBusy() -> Bool {
        let session = AVAudioSession.sharedInstance()
        if session.isOtherAudioPlaying {
            return true
        }
        if session.secondaryAudioShouldBeSilencedHint {
            return true
        }
        return false
    }

    /// 其他 App 此刻是否真的在出声。只看 isOtherAudioPlaying：
    /// secondaryAudio 提示在飞书挂断后会残留，拿来当「通话还没结束」会把恢复一直卡住。
    private func otherAppPlaying() -> Bool {
        return AVAudioSession.sharedInstance().isOtherAudioPlaying
    }

    private func pushEvent(_ event: String) {
        if pendingEvents.last == event {
            return
        }
        pendingEvents.append(event)
        if pendingEvents.count > 4 {
            pendingEvents.removeFirst()
        }
    }

    private func activateSession() -> Bool {
        guard !activatingSession else { return false }
        activatingSession = true
        defer { activatingSession = false }
        let session = AVAudioSession.sharedInstance()
        do {
            try session.setCategory(
                .playAndRecord,
                mode: .default,
                options: [.defaultToSpeaker]
            )
            try session.setActive(true)
            return true
        } catch {
            lastError = "音频会话失败"
            NSLog("[voice-note] m4a session failed \(error.localizedDescription)")
            return false
        }
    }

    private func openRecorder(_ path: String) -> Bool {
        let holding = keepAliveForInterrupt
        closeRecorder()
        if writeRecorder(path, bitRate: 64000) {
            keepAliveForInterrupt = false
            return true
        }
        try? FileManager.default.removeItem(atPath: path)
        if writeRecorder(path, bitRate: 0) {
            keepAliveForInterrupt = false
            return true
        }
        try? FileManager.default.removeItem(atPath: path)
        if holding {
            keepAliveForInterrupt = true
            startSilence()
        }
        return false
    }

    /// 静音循环只用来让系统把进程留在后台。样本几乎为零，听不到。
    private func startSilence() {
        if silencePlayer == nil {
            let url = silenceFileURL()
            silencePlayer = try? AVAudioPlayer(contentsOf: url)
            silencePlayer?.numberOfLoops = -1
            // 音量为 0 时系统不把它当成正在播放，飞书挂断后不会在后台唤醒。波形本身很小，听不到，也不会写进 m4a。
            silencePlayer?.volume = 1
            silencePlayer?.prepareToPlay()
        }
        _ = silencePlayer?.play()
        if silenceTimer == nil {
            let timer = Timer(timeInterval: 1.0, repeats: true) { [weak self] _ in
                self?.pokeSilence()
            }
            RunLoop.main.add(timer, forMode: .common)
            silenceTimer = timer
        }
    }

    private func pokeSilence() {
        guard keepAliveForInterrupt || silencePlayer != nil else {
            return
        }
        watchInterruptedAudio()
        if !otherAppPlaying() && silencePlayer?.isPlaying != true {
            _ = silencePlayer?.play()
        }
    }

    private func noteInterruptedRecorder() {
        guard !userPaused, !interruptHold, !currentPath.isEmpty, suspectStartedAt == nil else {
            return
        }
        suspectStartedAt = Date()
        beginWake()
        startWatchTimer()
    }

    /// 麦克风还在自己手里时，接着写已经打开的文件。
    /// 已经 stop() 过的录音器不能再 record()，那会从文件头覆盖接通前的内容。
    private func continueSameFile() -> Bool {
        guard let recorder = recorder, !currentPath.isEmpty else {
            return false
        }
        if recorder.isRecording {
            return true
        }
        guard !otherAppPlaying(), activateSession() else {
            return false
        }
        if recorder.record() {
            recorder.isMeteringEnabled = true
            return true
        }
        return false
    }

    private func startWatchTimer() {
        if watchTimer != nil {
            return
        }
        let timer = Timer(timeInterval: 0.4, repeats: true) { [weak self] _ in
            self?.watchInterruptedAudio()
        }
        RunLoop.main.add(timer, forMode: .common)
        watchTimer = timer
    }

    private func clearInterruptionWatch() {
        suspectStartedAt = nil
        micFreeSince = nil
        watchTimer?.invalidate()
        watchTimer = nil
    }

    private func watchInterruptedAudio() {
        guard !userPaused, !activatingSession else { return }
        let canActivate = interruptEnded || UIApplication.shared.applicationState == .active
        if !interruptHold {
            // 录音器可能先于 iOS 音频中断通知停下来。
            if recorder?.isRecording == false, Date() >= ignoreBeganUntil || otherAudioBusy() {
                noteInterruptedRecorder()
            }
            guard let startedAt = suspectStartedAt,
                  recorder?.isRecording != true,
                  Date().timeIntervalSince(startedAt) >= 0.8 else { return }
            // 短暂响铃后，如果原录音器能继续采集，就继续写同一个文件。
            if canActivate && continueSameFile() {
                interruptEnded = false
                clearInterruptionWatch()
                endWake()
                return
            }
            interruptBeganAt = startedAt
            suspectStartedAt = nil
            _ = closeRecorder()
            interruptHold = true
            keepAliveForInterrupt = true
            startSilence()
            pushEvent("began")
            logState("recorder stopped by audio interruption")
            return
        }
        guard canActivate, !otherAppPlaying() else {
            micFreeSince = nil
            return
        }
        guard let freeSince = micFreeSince else {
            micFreeSince = Date()
            return
        }
        guard Date().timeIntervalSince(freeSince) >= 1.2 else { return }
        micFreeSince = nil
        resumeRecordingAfterInterrupt()
    }

    private func resumeRecordingAfterInterrupt() {
        guard interruptHold, !userPaused, !otherAppPlaying(), !segmentLocalId.isEmpty else {
            return
        }
        beginWake()
        ignoreBeganUntil = Date().addingTimeInterval(1.5)
        // 系统通话占用音频输入时，激活录音会话会失败。
        guard activateSession() else {
            logState("resume deferred until the audio session can activate")
            return
        }
        if resumeKey.isEmpty {
            let stamp = Int(Date().timeIntervalSince1970 * 1000)
            let indexName = segmentIndexName.isEmpty ? "c\(stamp)" : "\(segmentIndexName)c\(stamp)"
            resumeKey = "\(segmentLocalId)|\(indexName)"
        }
        guard let path = preparePath(resumeKey) else {
            lastError = "录音路径无效"
            return
        }
        if openRecorder(path) {
            finishInterruptResume(path)
        }
    }

    /// 丢掉提前准备好的下一段。这个文件还没开始录，不能留在磁盘上被收成一段。
    private func discardArmedRecorder() {
        armedRecorder?.stop()
        armedRecorder = nil
        if !armedPath.isEmpty {
            try? FileManager.default.removeItem(atPath: armedPath)
        }
        armedPath = ""
    }

    private func finishInterruptResume(_ path: String) {
        resumeKey = ""
        interruptHold = false
        interruptEnded = false
        userPaused = false
        keepAliveForInterrupt = false
        clearInterruptionWatch()
        suppressBeganUntil = Date().addingTimeInterval(1.2)
        startSilence()
        discardArmedRecorder()
        endWake()
        pushEvent("ended")
        NSLog("[voice-note] resumed after interruption \(path)")
        logState("resumed after interruption")
    }

    private func beginWake() {
        if wakeTask != .invalid {
            return
        }
        wakeTask = UIApplication.shared.beginBackgroundTask(withName: "voice-note-call") { [weak self] in
            self?.endWake()
        }
    }

    private func endWake() {
        let task = wakeTask
        wakeTask = .invalid
        if task != .invalid {
            UIApplication.shared.endBackgroundTask(task)
        }
    }

    private func stopSilence() {
        silenceTimer?.invalidate()
        silenceTimer = nil
        silencePlayer?.stop()
        silencePlayer = nil
    }

    private func silenceFileURL() -> URL {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("voice-note-keepalive.wav")
        if FileManager.default.fileExists(atPath: url.path) {
            return url
        }
        let sampleRate = 8000
        let sampleCount = 4000
        var bytes = Data(capacity: 44 + sampleCount * 2)
        func appendU32(_ value: UInt32) {
            var little = value.littleEndian
            withUnsafeBytes(of: &little) { bytes.append(contentsOf: $0) }
        }
        func appendU16(_ value: UInt16) {
            var little = value.littleEndian
            withUnsafeBytes(of: &little) { bytes.append(contentsOf: $0) }
        }
        bytes.append(contentsOf: [0x52, 0x49, 0x46, 0x46])
        appendU32(UInt32(36 + sampleCount * 2))
        bytes.append(contentsOf: [0x57, 0x41, 0x56, 0x45])
        bytes.append(contentsOf: [0x66, 0x6d, 0x74, 0x20])
        appendU32(16)
        appendU16(1)
        appendU16(1)
        appendU32(UInt32(sampleRate))
        appendU32(UInt32(sampleRate * 2))
        appendU16(2)
        appendU16(16)
        bytes.append(contentsOf: [0x64, 0x61, 0x74, 0x61])
        appendU32(UInt32(sampleCount * 2))
        for i in 0..<sampleCount {
            let sample: Int16 = (i % 2 == 0) ? 24 : -24
            appendU16(UInt16(bitPattern: sample))
        }
        try? bytes.write(to: url)
        return url
    }

    /// bitRate 为 0 时不写码率，避开部分系统因码率拒绝 prepareToRecord。
    private func writeRecorder(_ path: String, bitRate: Int) -> Bool {
        var settings: [String: Any] = [
            AVFormatIDKey: Int(kAudioFormatMPEG4AAC),
            AVSampleRateKey: 16000,
            AVNumberOfChannelsKey: 1
        ]
        if bitRate > 0 {
            settings[AVEncoderBitRateKey] = bitRate
        }
        let session = AVAudioSession.sharedInstance()
        if !session.isInputAvailable {
            lastError = "麦克风不可用"
            NSLog("[voice-note] m4a record skipped: input unavailable path=\(path)")
            return false
        }
        do {
            let next = try AVAudioRecorder(url: URL(fileURLWithPath: path), settings: settings)
            let prepared = next.prepareToRecord()
            if !prepared || !next.record() {
                lastError = "录音器未能开始"
                NSLog("[voice-note] m4a record() failed prepared=\(prepared) category=\(session.category.rawValue) permission=\(session.recordPermission.rawValue) input=\(session.isInputAvailable) bitRate=\(bitRate) path=\(path)")
                next.stop()
                try? FileManager.default.removeItem(atPath: path)
                return false
            }
            lastError = ""
            next.isMeteringEnabled = true
            recorder = next
            currentPath = path
            return true
        } catch {
            lastError = "创建录音文件失败"
            NSLog("[voice-note] m4a recorder failed \(error.localizedDescription)")
            try? FileManager.default.removeItem(atPath: path)
            return false
        }
    }

    /// 停掉录音器并写完 m4a。没有正在写的文件返回 "1"；文件仍是 0 字节返回 "0"。
    private func closeRecorder() -> String {
        let path = currentPath
        let current = recorder
        if let current = current {
            lastClosedDurationMs = max(Int(current.currentTime * 1000), 0)
            current.stop()
        }
        recorder = nil
        currentPath = ""
        if path.isEmpty {
            return "1"
        }
        let attrs = try? FileManager.default.attributesOfItem(atPath: path)
        let size = (attrs?[.size] as? NSNumber)?.intValue ?? 0
        if size <= 0 || lastClosedDurationMs <= 0 {
            try? FileManager.default.removeItem(atPath: path)
            lastClosedDurationMs = 0
            lastError = "录音文件是空的"
            NSLog("[voice-note] m4a closed empty \(path)")
            return "0"
        }
        return "1"
    }

    private func preparePath(_ segmentKey: String) -> String? {
        let parts = segmentKey.split(separator: "|", maxSplits: 1).map { String($0) }
        guard parts.count == 2 else {
            return nil
        }
        let localId = sanitize(parts[0])
        let indexName = sanitize(parts[1])
        guard !localId.isEmpty, !indexName.isEmpty else {
            return nil
        }
        segmentLocalId = localId
        segmentIndexName = indexName
        let docs = NSSearchPathForDirectoriesInDomains(.documentDirectory, .userDomainMask, true).first
            ?? NSTemporaryDirectory()
        let dir = (docs as NSString).appendingPathComponent("voice-notes/\(localId)")
        do {
            try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        } catch {
            return nil
        }
        let path = (dir as NSString).appendingPathComponent("\(indexName).m4a")
        if FileManager.default.fileExists(atPath: path) {
            try? FileManager.default.removeItem(atPath: path)
        }
        return path
    }

    private func sanitize(_ raw: String) -> String {
        return raw.replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "..", with: "_")
    }
}
