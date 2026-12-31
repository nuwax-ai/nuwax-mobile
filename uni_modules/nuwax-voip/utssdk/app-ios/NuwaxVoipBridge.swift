import Foundation
import UIKit
import AVFoundation
import Security
import UserNotifications
#if canImport(LiveKit)
import LiveKit
#else
import LiveKitClient
#endif

/** All mutable call state is confined to main; Room delegates marshal back to main. */
@MainActor @objc public final class NuwaxVoipBridge: NSObject, @unchecked Sendable {
    public static let shared = NuwaxVoipBridge()
    private var configuration: [String: Any] = [:]
    private var events: [[String: Any]] = []
    private var diagnosticEvents: [[String: Any]] = []
    private var diagnosticEnabled = false
    private var diagnosticDropped = 0
    @objc public nonisolated static func setDiagnosticEnabled(_ enabled: Bool) {
        DispatchQueue.main.async {
            shared.diagnosticEnabled = enabled
            if !enabled { shared.diagnosticEvents.removeAll(); shared.diagnosticDropped = 0 }
        }
    }
    private func diagnosticCategory(_ type: String) -> String {
        ["snapshot", "localEnded", "meetingInvite", "meetingInviteSignal", "busyIncoming", "error", "connected", "openPage"].contains(type) ? type : "other"
    }
    private func diagnostic(_ stage: String, _ result: String, _ action: String = "none", category: String = "other") {
        guard diagnosticEnabled else { return }
        diagnosticEvents.append(["type": "nativeDiagnostic", "scope": configuration["scope"] as? String ?? "",
                                 "stage": stage, "result": result, "action": action, "category": category, "background": UIApplication.shared.applicationState != .active,
                                 "observedAt": Date().timeIntervalSince1970 * 1000])
        if diagnosticEvents.count > 128 { diagnosticDropped += diagnosticEvents.count - 128; diagnosticEvents.removeFirst(diagnosticEvents.count - 128) }
    }
    private var generation = 0
    private var snapshot: [String: Any]?
    private var terminal = Set<String>()
    private var terminalOrder: [String] = []
    private var imSocket: URLSessionWebSocketTask?
    private var business: Bool { configuration["protocol"] as? String == "im-voip-v1" }
    private var stream: Task<Void, Never>?
    private var expiryTask: Task<Void, Never>?
    private var remoteLeftTask: Task<Void, Never>?
    private var remoteLeftToken: UUID?
    private var everHadRemote = false
    private var mediaTask: Task<Void, Never>?
    private var reconnectTask: Task<Void, Never>?
    private var reconnectWindow = NuwaxVoipReconnectWindow()
    private var audioLifecycle: NuwaxVoipAudioLifecycle?
    private var audioInterrupted = false
    private var history = NuwaxVoipCallHistory()
    private var historyStorage: NuwaxVoipHistoryStorage?
    private var room: Room?
    private var mediaId = ""
    private var connected = false, peerReady = false, readySent = false
    private var mediaIssues: [String: String] = [:]
    private var microphone = true, camera = false, audioActive = false
    private var remoteVideo = false
    private var switchingCameraTrack: LocalVideoTrack?
    private var cameraPublicationTask: Task<Void, Error>?
    private let videoPictureInPicture = NuwaxVoipVideoPictureInPicture()
    private var ownsCallAudio = false
    private var chosenAudioRoute: String?
    private var audioRouteChosen: Bool { chosenAudioRoute != nil }
    private var ringbackPlayer: AVAudioPlayer?
    private var defaultAudioRoutePending = false
    private var visibleCallPageID: String?
    private var legacyRouteRevocation: Task<Bool, Never>?
    private var views: [WeakVideoView] = []
    private let prefix = "/api/instant-message/calls"
    private let service = "com.nuwax.voip.session"

    private func trace(_ stage: String) {
        #if DEBUG
        NSLog("[NuwaxVoipNative] %@", stage)
        #endif
    }

    @objc public nonisolated static func isTestPackage() -> Bool {
        #if DEBUG
        return Bundle.main.object(forInfoDictionaryKey: "NuwaxVoipDeviceTest") as? Bool == true
        #else
        return false
        #endif
    }

    @objc public nonisolated static func restoreOnLaunch() {
        if Thread.isMainThread { MainActor.assumeIsolated { shared.restore() } } else { DispatchQueue.main.sync { shared.restore() } }
    }
    @objc public nonisolated static func syncGetuiPushRoute() {
        DispatchQueue.main.async { shared.revokeLegacyPushRoute() }
    }
    @objc public nonisolated static func postMeetingInvitationNotice(_ title: String, _ body: String, _ payload: String, _ inviteId: String) {
        let content = UNMutableNotificationContent()
        content.title = title
        content.body = body
        content.sound = invitationNotificationSound()
        // Match the UniPush local-notification envelope so onPushMessage still handles taps.
        content.userInfo = ["payload": payload]
        let identifier = inviteId.isEmpty ? UUID().uuidString : "meeting-invite-\(inviteId)"
        let trigger = UNTimeIntervalNotificationTrigger(timeInterval: 1, repeats: false)
        let request = UNNotificationRequest(identifier: identifier, content: content, trigger: trigger)
        UNUserNotificationCenter.current().add(request)
    }
    @objc public nonisolated static func revokeBeforeLogout(_ completion: @escaping @Sendable (Bool) -> Void) {
        DispatchQueue.main.async {
            let revocation = shared.reset()
            Task { @MainActor in
                let released = await revocation?.value ?? true
                shared.trace("Legacy push logout revoke acknowledged=\(released)")
                completion(released)
            }
        }
    }
    @objc public nonisolated static func execute(_ raw: String) {
        DispatchQueue.main.async {
            guard let data = raw.data(using: .utf8), let command = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return }
            shared.executeOnMain(command)
        }
    }
    @objc public nonisolated static func drainEvents(_: String) -> String {
        let read = { @MainActor () -> String in
            var result = shared.events + shared.diagnosticEvents
            if shared.diagnosticDropped > 0 {
                result.append(["type": "nativeDiagnostic", "scope": shared.configuration["scope"] as? String ?? "",
                               "stage": "diagnostic_queue", "result": "overflow", "count": shared.diagnosticDropped,
                               "observedAt": Date().timeIntervalSince1970 * 1000])
            }
            shared.events = []; shared.diagnosticEvents = []; shared.diagnosticDropped = 0
            return String(data: (try? JSONSerialization.data(withJSONObject: result)) ?? Data("[]".utf8), encoding: .utf8) ?? "[]"
        }
        return Thread.isMainThread ? MainActor.assumeIsolated(read) : DispatchQueue.main.sync(execute: read)
    }
    @objc public nonisolated static func requestPermissions(_ mediaType: String, _ completion: @escaping @Sendable (Bool) -> Void) {
        AVCaptureDevice.requestAccess(for: .audio) { microphone in
            if !microphone || mediaType != "video" { DispatchQueue.main.async { completion(microphone) }; return }
            AVCaptureDevice.requestAccess(for: .video) { camera in DispatchQueue.main.async { completion(microphone && camera) } }
        }
    }
    @objc public nonisolated static func openAppSettings() {
        DispatchQueue.main.async {
            if let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) }
        }
    }
    @objc public nonisolated static func createVideoView(_ local: Bool) -> UIView {
        MainActor.assumeIsolated {
            let video = VideoView()
            shared.views.append(WeakVideoView(video, local: local))
            shared.refreshViews()
            if !local {
                // The UTS binding attaches the view after this method returns.
                DispatchQueue.main.async { shared.refreshViews() }
            }
            return video
        }
    }
    @objc public nonisolated static func releaseVideoView(_ view: UIView) {
        MainActor.assumeIsolated {
            (view as? VideoView)?.track = nil
            shared.views.removeAll { $0.view == nil || $0.view === view }
            shared.refreshViews()
        }
    }
    private func emit(_ type: String, _ values: [String: Any] = [:]) {
        var event = values; event["type"] = type; event["scope"] = configuration["scope"] as? String ?? ""
        event["callId"] = snapshot?["callId"] as? String ?? ""
        events.append(event); while events.count > 256 { let removed = events.removeFirst(); diagnostic("queue", "overflow", category: diagnosticCategory(removed["type"] as? String ?? "")) }
    }
    private func emitSnapshot(_ value: [String: Any]) {
        let incoming = value["state"] as? String == "ringing"
            && value["calleeId"] as? String == configuration["userId"] as? String
        emit("snapshot", ["snapshot": value, "foregroundIncomingPage": incoming])
    }
    private func executeOnMain(_ command: [String: Any]) {
        let operation = command["op"] as? String ?? ""
        if operation == "initialize" { initialize(command); return }
        if operation == "reset" { reset(); return }
        guard command["scope"] as? String == configuration["scope"] as? String else { return }
        let commandId = command["callId"] as? String ?? ""
        if ["action", "microphone", "camera", "speaker", "audioRoute", "switchCamera", "ringback"].contains(operation), commandId != snapshot?["callId"] as? String { return }
        switch operation {
        case "reset": reset()
        case "refreshAccessToken":
            guard let token = command["accessToken"] as? String, !token.isEmpty, !configuration.isEmpty else { return }
            configuration["accessToken"] = token
            persist()
        case "history": emitHistory()
        case "clearHistory": history.clear(); saveHistory()
        case "invitation":
            if business, let conv = command["convId"] as? String, let msg = command["msgId"] as? String {
                guard [conv, msg].allSatisfy({ $0.range(of: "^[A-Za-z0-9_-]{1,128}\\z", options: .regularExpression) != nil }) else { return }
                let expiresAt = (command["expiresAt"] as? NSNumber)?.doubleValue ?? 0
                guard expiresAt == 0 || (expiresAt.isFinite && expiresAt > Date().timeIntervalSince1970 * 1000) else { return }
                let run = generation
                Task {
                    guard run == self.generation else { return }
                    guard let message = try? await self.request("/api/instant-message/messages/\(msg)?convId=\(conv)", absolute: true),
                          run == self.generation, self.wireString(message["convId"]) == conv,
                          self.wireString(message["msgId"]) == msg else { return }
                    await self.receiveInvitation(message, notificationCallID: commandId, notificationExpiry: expiresAt,
                                                 senderAvatar: NuwaxVoipPushInvitation.avatarReference(command["senderAvatar"]))
                }
            }
        case "meetingInviteHandled":
            receiveSignal(["eventType": "meeting:invite-handled", "payload": ["inviteId": command["inviteId"] as? String ?? ""]])
        case "watch":
            if let value = command["snapshot"] as? [String: Any] {
                let id = value["callId"] as? String ?? ""
                guard NuwaxVoipCallPolicy.mayWatch(callID: id, currentID: snapshot?["callId"] as? String, pendingIDs: []) else {
                    events.append(["type": "localEnded", "scope": configuration["scope"] as? String ?? "", "callId": id, "reason": "busy"])
                    while events.count > 256 { let removed = events.removeFirst(); diagnostic("queue", "overflow", category: diagnosticCategory(removed["type"] as? String ?? "")) }
                    if let current = snapshot { emitSnapshot(current) }
                    return
                }
                adopt(value)
            }
        case "action":
            let action = command["action"] as? String ?? ""
            let media = command["answerMediaType"] as? String ?? "audio"
            Task {
                guard self.snapshot?["callId"] as? String == commandId else { return }
                _ = await self.action(action, answerMediaType: media)
            }
        case "microphone":
            let enabled = command["enabled"] as? Bool ?? false
            Task {
                guard self.snapshot?["callId"] as? String == commandId else { return }
                await self.setMicrophone(enabled)
            }
        case "camera": Task { guard self.snapshot?["callId"] as? String == commandId else { return }; await self.setCamera(command["enabled"] as? Bool ?? false) }
        case "ringback":
            if command["enabled"] as? Bool == true { startRingback() } else { stopRingback() }
        case "audioRoute":
            selectAudioRoute(command["route"] as? String ?? "")
        case "speaker":
            selectAudioRoute(command["enabled"] as? Bool == true ? "speaker" : "earpiece")
        case "switchCamera":
            Task {
                guard self.snapshot?["callId"] as? String == commandId else { return }
                await self.switchCamera()
            }
        case "callPageVisibility":
            if command["visible"] as? Bool == true, commandId == snapshot?["callId"] as? String {
                visibleCallPageID = commandId
            } else if visibleCallPageID == commandId {
                visibleCallPageID = nil
            }
            updateProximity()
            refreshViews()
        default: break
        }
    }
    private func initialize(_ config: [String: Any]) {
        trace("initialize requested")
        #if !DEBUG
        guard config["development"] as? Bool != true else { return }
        #endif
        guard config["development"] as? Bool == true || config["qaAccepted"] as? Bool == true || config["businessEnabled"] as? Bool == true,
              let base = config["apiBaseUrl"] as? String, let url = URL(string: base), url.host != nil,
              url.scheme == "https" || (config["development"] as? Bool == true && url.scheme == "http"),
              let token = config["accessToken"] as? String, !token.isEmpty,
              let user = config["userId"] as? String, !user.isEmpty else { return }
        // An internal QA IPA must reject a production context left in Keychain
        // by a prior installation, before opening any native transport.
        guard NuwaxVoipClientPolicy.allowsOrigin(base, pinnedOrigin: Bundle.main.object(forInfoDictionaryKey: "NuwaxAPIOrigin") as? String) else {
            trace("signed host origin mismatch rejected"); return
        }
        trace("initialize accepted")
        let same = configuration["userId"] as? String == user && configuration["apiBaseUrl"] as? String == base && configuration["deviceId"] as? String == config["deviceId"] as? String
        let reuseTransport = NuwaxVoipClientPolicy.sharesTransport(configuration, config)
        if !same && !configuration.isEmpty { reset() }
        let savedRegistration = same ? configuration["apnsRegistration"] : nil
        configuration = config
        if !same {
            historyStorage = NuwaxVoipHistoryStorage(origin: base, userID: user)
            history = NuwaxVoipCallHistory(data: historyStorage?.read(), recoveringAt: Date().timeIntervalSince1970 * 1000)
        }
        if configuration["apnsRegistration"] == nil { configuration["apnsRegistration"] = savedRegistration }
        configuration.removeValue(forKey: "pushRoutePaused")
        configuration.removeValue(forKey: "pushRouteRevoked")
        configuration.removeValue(forKey: "systemUUIDs")
        terminalOrder = NuwaxVoipCallPolicy.terminalHistory((config["terminalCallIds"] as? [String] ?? []) + terminalOrder)
        terminal = Set(terminalOrder)
        if !same {
            for record in history.records where record.reason == "processInterrupted" { rememberTerminal(record.callId) }
            saveHistory()
        } else { emitHistory() }
        if audioLifecycle == nil {
            audioLifecycle = NuwaxVoipAudioLifecycle(routeChanged: { [weak self] in self?.emitAudioRoutes() },
                interrupted: { [weak self] began, resume, reason in self?.handleInterruption(began: began, resume: resume, reason: reason) },
                mediaReset: { [weak self] in if self?.snapshot != nil { self?.finish("audioReset") } },
                foreground: { [weak self] in self?.becameActive() },
                background: { [weak self] in self?.enteredBackground() })
        }
        persist()
        UserDefaults.standard.set(true, forKey: "nuwax-voip-install-session")
        revokeLegacyPushRoute()
        if !reuseTransport { startStream() }
        if let value = snapshot {
            emitSnapshot(value)
            emit("audioRoutePending", ["enabled": defaultAudioRoutePending])
            emitAudioRoutes()
            if connected { emit("connected") }; if peerReady { emit("peerMediaReady") }
            emit("microphone", ["enabled": microphone]); emit("camera", ["enabled": camera])
            for (device, reason) in mediaIssues { emit(device, ["code": reason]) }
            emit("remoteVideo", ["enabled": remoteVideo])
            emit("cameraSwitching", ["enabled": switchingCameraTrack != nil])
        }
    }

    private func meetingCloudRequest(_ body: [String: Any], config: [String: Any]) async throws -> [String: Any] {
        guard let origin = config["apiBaseUrl"] as? String,
              let environment = config["pushBusinessEnvironment"] as? String,
              let address = config["meetingInviteCloudUrl"] as? String,
              let url = NuwaxVoipClientPolicy.meetingCloudURL(origin: origin, environment: environment, address: address),
              let token = config["accessToken"] as? String, !token.isEmpty else { throw VoipError.invalid }
        var request = URLRequest(url: url, timeoutInterval: 5)
        request.httpMethod = "POST"
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONSerialization.data(withJSONObject: body)
        let (data, response) = try await URLSession.shared.data(for: request)
        guard (response as? HTTPURLResponse)?.statusCode == 200, response.url == url,
              let envelope = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              envelope["code"] as? String == "0000", let fields = envelope["data"] as? [String: Any] else { throw VoipError.invalid }
        return fields
    }

    /// Revoke the old registration ID without unregistering the normal IM push CID.
    @discardableResult private func revokeLegacyPushRoute() -> Task<Bool, Never>? {
        if let legacyRouteRevocation { return legacyRouteRevocation }
        guard let stored = configuration["apnsRegistration"] as? [String: Any],
              let device = NuwaxVoipApnsDevice(stored: stored) else { return nil }
        let settings = configuration
        let run = generation
        let transport: NuwaxVoipApnsRegistration.Transport = { [weak self] body in
            guard let self else { throw VoipError.invalid }
            if body["iosVoip"] != nil {
                return try await self.request("/api/instant-message/devices", body: body, absolute: true, captured: settings)
            }
            return try await self.request("/devices", body: body, captured: settings)
        }
        let lease = NuwaxVoipApnsRegistration(restored: device, transport: transport, changed: { _, _ in })
        let imRevocation = lease.stop(revoke: true)
        let revocation = Task { @MainActor in
            defer { if generation == run { legacyRouteRevocation = nil } }
            var meetingReleased = true
            if let cid = device.cid, let endpoint = settings["meetingInviteCloudUrl"] as? String, !endpoint.isEmpty {
                let body = ["meetingAction": "unbind", "cid": cid, "registrationId": device.registrationId,
                            "environment": device.environment]
                let response = try? await meetingCloudRequest(body, config: settings)
                meetingReleased = response?["registered"] as? Bool == false
            }
            let imReleased = await imRevocation?.value ?? true
            let released = imReleased && meetingReleased
            if released, generation == run {
                configuration.removeValue(forKey: "apnsRegistration")
                persist()
            }
            trace("legacy push route released=\(released)")
            return released
        }
        legacyRouteRevocation = revocation
        return revocation
    }
    private func request(_ path: String, body: [String: Any]? = nil, absolute: Bool = false, captured: [String: Any]? = nil) async throws -> [String: Any] {
        let run = generation; let config = captured ?? configuration
        guard let base = config["apiBaseUrl"] as? String, let url = URL(string: base + (absolute ? "" : prefix) + path) else { throw VoipError.invalid }
        var request = URLRequest(url: url, timeoutInterval: 4)
        request.setValue("Bearer \(config["accessToken"] as? String ?? "")", forHTTPHeaderField: "Authorization")
        request.setValue(config["deviceId"] as? String, forHTTPHeaderField: "X-Call-Device-Id")
        if let body { request.httpMethod = "POST"; request.httpBody = try JSONSerialization.data(withJSONObject: body); request.setValue("application/json", forHTTPHeaderField: "Content-Type") }
        let (data, response) = try await URLSession.shared.data(for: request)
        if captured == nil, run == generation, let status = (response as? HTTPURLResponse)?.statusCode,
           NuwaxVoipCallPolicy.isAuthenticationFailure(status),
           config["accessToken"] as? String == configuration["accessToken"] as? String {
            invalidateSession("sessionExpired"); throw VoipError.invalid
        }
        guard (captured != nil || run == generation), (response as? HTTPURLResponse)?.statusCode == 200,
              let envelope = try JSONSerialization.jsonObject(with: data) as? [String: Any], envelope["code"] as? String == "0000",
              let value = envelope["data"] as? [String: Any] else { throw VoipError.invalid }
        return value
    }
    private func invalidateSession(_ reason: String) {
        let event: [String: Any] = ["type": "localEnded", "scope": configuration["scope"] as? String ?? "",
                                   "callId": snapshot?["callId"] as? String ?? "", "reason": reason]
        var error = event; error["type"] = "error"; error["code"] = "CALL_SESSION_EXPIRED"
        reset(); events.append(error); events.append(event)
    }
    private func startStream() {
        imSocket?.cancel(with: .goingAway, reason: nil); imSocket = nil
        stream?.cancel(); if business { startImStream(); return }; let run = generation
        stream = Task { @MainActor in
            var cursor = ""
            while !Task.isCancelled && run == self.generation {
                let config = self.configuration
                do {
                    guard let url = URL(string: (config["apiBaseUrl"] as? String ?? "") + self.prefix + "/events") else { return }
                    var request = URLRequest(url: url); request.timeoutInterval = 60
                    request.setValue("Bearer \(config["accessToken"] as? String ?? "")", forHTTPHeaderField: "Authorization")
                    request.setValue(config["deviceId"] as? String, forHTTPHeaderField: "X-Call-Device-Id")
                    request.setValue(cursor, forHTTPHeaderField: "Last-Event-ID")
                    let (bytes, response) = try await URLSession.shared.bytes(for: request)
                    if Task.isCancelled { return }
                    if let status = (response as? HTTPURLResponse)?.statusCode, status == 401 || status == 403 {
                        if config["accessToken"] as? String != self.configuration["accessToken"] as? String { continue }
                        self.invalidateSession("sessionExpired"); return
                    }
                    guard (response as? HTTPURLResponse)?.statusCode == 200,
                          (response as? HTTPURLResponse)?.value(forHTTPHeaderField: "Content-Type")?.hasPrefix("text/event-stream") == true else { throw VoipError.invalid }
                    for try await line in bytes.lines {
                        if Task.isCancelled || run != self.generation { return }
                        if line.hasPrefix("id: ") { cursor = String(line.dropFirst(4)) }
                        if line.hasPrefix("data: "), let data = String(line.dropFirst(6)).data(using: .utf8), let value = try? JSONSerialization.jsonObject(with: data) as? [String: Any] { self.adopt(value) }
                    }
                } catch { /* no token-bearing error output */ }
                try? await Task.sleep(nanoseconds: 1_000_000_000)
            }
        }
    }
    private func wireString(_ value: Any?) -> String { value.map { String(describing: $0) } ?? "" }
    private func frame(_ op: Int, _ body: [String: Any] = [:], reqId: String = UUID().uuidString) -> String {
        let data = try? JSONSerialization.data(withJSONObject: ["v": 1, "op": op, "reqId": reqId, "ts": Int64(Date().timeIntervalSince1970 * 1000), "body": body])
        return String(data: data ?? Data(), encoding: .utf8) ?? ""
    }
    /** Separate IM tab keeps the app's ordinary device route and push registration intact. */
    private func startImStream() {
        let run = generation
        stream = Task { @MainActor in
            var retry: UInt64 = 1_000_000_000
            while !Task.isCancelled && run == self.generation {
                let config = self.configuration
                let base = (config["apiBaseUrl"] as? String ?? "").replacingOccurrences(of: "https://", with: "wss://").replacingOccurrences(of: "http://", with: "ws://")
                guard let url = URL(string: base + "/instant-message/ws") else { return }
                let socket = URLSession.shared.webSocketTask(with: url, protocols: ["im-v1"]); self.imSocket = socket
                self.trace("control opening")
                socket.resume()
                var heartbeat: Task<Void, Never>?
                var pongTimeout: Task<Void, Never>?
                var pendingPingId: String?
                var rejected = false
                let handshake = Task { @MainActor in
                    do { try await Task.sleep(nanoseconds: 10_000_000_000) } catch { return }
                    socket.cancel(with: .goingAway, reason: nil)
                }
                do {
                    let physical = (config["deviceId"] as? String ?? "").components(separatedBy: "#").first ?? ""
                    try await socket.send(.string(self.frame(1000, ["token": config["accessToken"] as? String ?? "", "deviceId": physical + "#voip", "platform": "ios", "lastAckSeq": 0])))
                    receive: while !Task.isCancelled && run == self.generation {
                        let received = try await socket.receive()
                        guard self.imSocket === socket, run == self.generation else { break }
                        guard case .string(let text) = received, let bytes = text.data(using: .utf8), let env = try JSONSerialization.jsonObject(with: bytes) as? [String: Any] else { continue }
                        let body = env["body"] as? [String: Any] ?? [:]
                        switch env["op"] as? Int ?? 0 {
                        case 1001:
                            guard heartbeat == nil else { continue receive }
                            self.trace("control authenticated")
                            handshake.cancel()
                            retry = 1_000_000_000
                            let interval = UInt64(max(5, min(300, body["heartbeatInterval"] as? Int ?? 30))) * 1_000_000_000
                            heartbeat = Task { @MainActor in
                                while !Task.isCancelled {
                                    do {
                                        try await Task.sleep(nanoseconds: interval)
                                        try Task.checkCancellation()
                                        guard pendingPingId == nil else { continue }
                                        let reqId = UUID().uuidString
                                        pendingPingId = reqId
                                        pongTimeout = Task { @MainActor in
                                            do { try await Task.sleep(nanoseconds: 10_000_000_000) } catch { return }
                                            guard !Task.isCancelled, pendingPingId == reqId, self.imSocket === socket else { return }
                                            self.diagnostic("control", "heartbeat_timeout", category: "error")
                                            socket.cancel(with: .goingAway, reason: nil)
                                        }
                                        try await socket.send(.string(self.frame(2000, reqId: reqId)))
                                    } catch {
                                        if !Task.isCancelled { self.trace("control heartbeat send failed") }
                                        socket.cancel(with: .goingAway, reason: nil)
                                        return
                                    }
                                }
                            }
                        case 2001:
                            if let reqId = pendingPingId, env["reqId"] as? String == reqId {
                                pendingPingId = nil
                                pongTimeout?.cancel()
                                pongTimeout = nil
                            }
                        case 1002, 9000:
                            rejected = true; self.trace("control rejected")
                            let kicked = (env["op"] as? Int) == 9000
                            // Keep retryable CONNECT_REJECT codes aligned with utils/im/imProtocol.uts.
                            let code = body["code"] as? String ?? env["code"] as? String
                            let retryable = code == "IM_90002" || code == "IM_10503"
                            if kicked || (!retryable && config["accessToken"] as? String == self.configuration["accessToken"] as? String) {
                                self.invalidateSession(kicked ? "sessionReplaced" : "sessionExpired")
                            }
                            socket.cancel(with: .normalClosure, reason: nil)
                        case 3002:
                            if body["msgType"] as? String == "voip" {
                                try await socket.send(.string(self.frame(3003, ["convId": self.wireString(body["convId"]), "seq": body["seq"] ?? 0])))
                                guard run == self.generation, self.imSocket === socket else { break receive }
                                await self.receiveInvitation(body)
                            }
                        case 3007: self.receiveSignal(body)
                        default: break
                        }
                        if rejected { break }
                    }
                } catch { self.trace("control connection failed") }
                handshake.cancel()
                heartbeat?.cancel()
                pongTimeout?.cancel()
                socket.cancel(with: .goingAway, reason: nil)
                if self.imSocket === socket { self.imSocket = nil }
                if Task.isCancelled || (rejected && run != self.generation) { return }
                try? await Task.sleep(nanoseconds: retry); retry = min(30_000_000_000, retry * 2)
            }
        }
    }
    private func receiveInvitation(_ message: [String: Any], notificationCallID: String = "", notificationExpiry: Double = 0,
                                   senderAvatar: String? = nil) async {
        trace("control invitation received")
        guard var next = await businessInvitation(message, senderAvatar: senderAvatar), let id = next["callId"] as? String,
              notificationCallID.isEmpty || notificationCallID == id,
              !terminal.contains(id),
              let messageExpiry = next["expiresAt"] as? Double,
              let expiry = NuwaxVoipCallPolicy.incomingExpiry(messageExpiry: messageExpiry, notificationExpiry: notificationExpiry,
                                                             now: Date().timeIntervalSince1970 * 1000) else { return }
        next["expiresAt"] = expiry
        adoptBusinessInvitation(next)
    }
    private func businessInvitation(_ message: [String: Any], senderAvatar: String? = nil) async -> [String: Any]? {
        let run = generation, user = configuration["userId"] as? String
        // ★智能体主动拨号：后端 meetings/agent-call 以 senderType=BOT(2) 发 voip 邀请（真人拨号是 HUMAN(1)）。
        guard message["msgType"] as? String == "voip", [1, 2].contains(message["senderType"] as? Int ?? 1), (message["msgStatus"] as? Int ?? 1) == 1,
              let body = message["body"] as? [String: Any], let id = body["callId"] as? String, let roomName = body["roomName"] as? String,
              let media = body["mediaType"] as? String, ["audio", "video"].contains(media), !roomName.isEmpty,
              id.range(of: "^[A-Za-z0-9_-]{1,128}$", options: .regularExpression) != nil else { return nil }
        let sender = wireString(message["senderId"]), conv = wireString(message["convId"]), sent = (message["sendTime"] as? NSNumber)?.doubleValue ?? 0
        guard sender != user, sent > 0, sent + 60000 > Date().timeIntervalSince1970 * 1000,
              [sender, conv].allSatisfy({ $0.range(of: "^[A-Za-z0-9_-]{1,128}\\z", options: .regularExpression) != nil }) else { return nil }
        guard let conversation = try? await request("/api/instant-message/conversations/\(conv)", absolute: true),
              run == generation, user == configuration["userId"] as? String,
              conversation["convType"] as? Int == 1, wireString(conversation["peerUserId"]) == sender else { return nil }
        let callerAvatar = NuwaxVoipClientPolicy.avatarURL(conversation["peerAvatar"])
            ?? NuwaxVoipClientPolicy.avatarURL(message["senderAvatar"]) ?? senderAvatar ?? ""
        let name = NuwaxVoipPushInvitation.callerName(excluding: [id, sender], conversation["peerName"], message["senderName"]) ?? sender
        let next: [String: Any] = ["protocol": "im-voip-v1", "callId": id, "roomName": roomName, "msgId": wireString(message["msgId"]), "convId": conv, "version": 1, "state": "ringing", "callerId": sender, "calleeId": configuration["userId"] as? String ?? "", "callerDeviceId": "", "acceptedDeviceId": "", "mediaType": media, "displayName": name, "callerDisplayName": name, "calleeDisplayName": configuration["userId"] as? String ?? "", "callerAvatar": callerAvatar, "expiresAt": sent + 60000]
        return next
    }
    private func adoptBusinessInvitation(_ next: [String: Any]) {
        guard let id = next["callId"] as? String, !terminal.contains(id) else { return }
        if let current = snapshot {
            if current["callId"] as? String != id {
                emit("busyIncoming", ["callerName": next["callerDisplayName"] as? String ?? "",
                                      "callerAvatar": next["callerAvatar"] as? String ?? "",
                                      "mediaType": next["mediaType"] as? String ?? "audio"])
                notifyBusinessEnd(next, reason: "busy"); rememberTerminal(id); return
            }
            if let updated = NuwaxVoipClientPolicy.backfillCallerAvatar(current, from: next) {
                snapshot = updated
                emitSnapshot(updated)
            }
            return
        }
        adopt(next)
        guard snapshot?["callId"] as? String == id,
              NuwaxVoipClientPolicy.avatarURL(next["callerAvatar"]) == nil,
              let caller = next["callerId"] as? String else { return }

        // Resolve artwork without delaying the incoming page.
        let run = generation, settings = configuration
        Task { @MainActor [weak self] in
            guard let self, run == self.generation,
                  let response = try? await self.request("/api/instant-message/contacts", absolute: true, captured: settings),
                  run == self.generation, let current = self.snapshot,
                  let contacts = response["items"] as? [[String: Any]],
                  let updated = NuwaxVoipClientPolicy.backfillCallerAvatar(current, callID: id, callerID: caller, contacts: contacts) else { return }
            self.snapshot = updated
            self.emitSnapshot(updated)
        }
    }
    private func receiveSignal(_ event: [String: Any]) {
        guard let payload = event["payload"] as? [String: Any] else { return }
        let type = event["eventType"] as? String ?? ""
        if type == "meeting:invite" {
            guard let invitation = NuwaxVoipPushInvitation(meetingSignal: payload, userId: wireString(configuration["userId"]),
                      now: Date().timeIntervalSince1970 * 1000), !terminal.contains(invitation.systemKey) else { return }
            emit("meetingInviteSignal", ["event": event])
            return
        }
        if type == "meeting:invite-handled" {
            let invite = wireString(payload["inviteId"])
            if !invite.isEmpty { rememberTerminal(NuwaxVoipPushInvitation.meetingSystemKey(invite)) }
            emit("meetingInviteSignal", ["event": event])
            return
        }
        let isAnswer = type == "voip:answered"
        guard isAnswer || ["voip:cancel", "voip:timeout", "voip:decline"].contains(type) else { return }
        trace("control signal received type=\(type)")
        let id = wireString(payload["callId"])
        let conv = wireString(payload["convId"])
        let msg = wireString(payload["msgId"])
        guard !conv.isEmpty else { diagnostic("signal", "missing_conv", String(type.dropFirst(5))); return }
        let user = configuration["userId"] as? String
        let answeredByCurrentUser = wireString(payload["userId"]) == user
        if let call = snapshot, wireString(call["convId"]) == conv,
           NuwaxVoipCallPolicy.matches(signalID: id, messageID: msg, callID: wireString(call["callId"]), callMessageID: wireString(call["msgId"])) {
            diagnostic("signal", "matched", String(type.dropFirst(5)))
            let state = wireString(call["state"])
            trace("control signal matched snapshot type=\(type) state=\(state)")
            if isAnswer {
                if call["calleeId"] as? String == user, answeredByCurrentUser, state == "ringing", wireString(call["acceptedDeviceId"]).isEmpty {
                    finish("answeredElsewhere", notifyRemote: false)
                } else if call["callerId"] as? String == user, state == "ringing" {
                    project("connecting")
                }
            } else if type == "voip:decline", wireString(payload["reason"]) == "busy", ["ringing", "connecting"].contains(state) {
                finish("busy", notifyRemote: false)
            } else if let reason = NuwaxVoipCallPolicy.signalEndReason(type: type, state: state) { finish(reason, notifyRemote: false) }
            return
        }
        diagnostic("signal", "unmatched", String(type.dropFirst(5)))
        guard snapshot?["callId"] as? String != id, !isAnswer || answeredByCurrentUser else { return }
        // A terminal signal may arrive before the invitation itself.
        if !id.isEmpty { rememberTerminal(id) }
    }
    private func project(_ state: String, media: String? = nil) {
        guard var call = snapshot else { return }
        call["state"] = state; call["version"] = (call["version"] as? Int ?? 0) + 1
        if let media { call["mediaType"] = media }
        if state == "connecting" {
            if call["calleeId"] as? String == configuration["userId"] as? String { call["acceptedDeviceId"] = configuration["deviceId"] }
            call["connectExpiresAt"] = Date().timeIntervalSince1970 * 1000 + 30000
        }
        if state == "active" { call["connectedAt"] = Date().timeIntervalSince1970 * 1000 }
        adopt(call)
    }
    private func businessCredentials(_ call: [String: Any]) async throws -> [String: Any] {
        let room = wireString(call["roomName"]).addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? ""
        let result = try await request("/api/instant-message/meetings/rtc/rooms/\(room)/tokens", body: ["platform": "ios", "deviceId": configuration["deviceId"] as? String ?? "", "displayName": configuration["userId"] as? String ?? ""], absolute: true)
        return ["serverUrl": result["wsUrl"] as? String ?? "", "participantToken": result["token"] as? String ?? ""]
    }
    private func businessBody(_ call: [String: Any]) -> [String: Any] {
        ["convId": wireString(call["convId"]), "msgId": wireString(call["msgId"]), "callId": wireString(call["callId"]), "roomName": wireString(call["roomName"])]
    }
    private func mediaJoined() async throws {
        guard let call = snapshot else { return }
        let settings = configuration, run = generation
        if call["callerId"] as? String == configuration["userId"] as? String {
            let result = try await request("/api/instant-message/messages", body: ["convId": wireString(call["convId"]), "deviceId": configuration["deviceId"] as? String ?? "", "clientMsgId": wireString(call["callId"]), "msgType": "voip", "body": ["callId": wireString(call["callId"]), "roomName": wireString(call["roomName"]), "mediaType": wireString(call["mediaType"])]], absolute: true, captured: settings)
            guard run == generation, snapshot?["callId"] as? String == call["callId"] as? String else { var late = call; late["msgId"] = wireString(result["msgId"]); notifyBusinessEnd(late, reason: "cancel", captured: settings); return }
            if var next = snapshot {
                let now = Date().timeIntervalSince1970 * 1000
                next["msgId"] = wireString(result["msgId"]); next["version"] = (next["version"] as? Int ?? 0) + 1
                next["expiresAt"] = NuwaxVoipCallPolicy.ringDeadline(sendTime: result["sendTime"] as? Double, acknowledgedAt: now)
                if next["state"] as? String == "ringing", (next["expiresAt"] as? Double ?? 0) <= now { snapshot = next; finish("timeout"); return }
                adopt(next)
            }
        } else {
            do { _ = try await request("/answered", body: businessBody(call)) }
            catch {
                if Task.isCancelled { throw error }
                if run == generation, snapshot?["callId"] as? String == call["callId"] as? String { trace("answer report unavailable; media retained") }
            }
        }
    }
    private func businessAction(_ action: String, media: String) async -> Bool {
        guard let call = snapshot else { return false }
        switch action {
        case "accept":
            guard call["calleeId"] as? String == configuration["userId"] as? String,
                  media == "audio" || (media == "video" && call["mediaType"] as? String == "video") else { return false }
            guard call["state"] as? String == "ringing", microphonePermission else { emit("error", ["code": "CALL_PERMISSION_REQUIRED"]); return false }
            project("connecting", media: call["mediaType"] as? String == "video" ? media : "audio"); return true
        case "ready": if connected && peerReady { project("active") }; return true
        case "end", "cancel", "reject", "busy":
            let state = wireString(call["state"])
            let reason = action == "busy" ? "busy" : NuwaxVoipCallPolicy.endReason(action: action, state: state,
                callee: call["calleeId"] as? String == configuration["userId"] as? String)
            finish(reason, hangup: NuwaxVoipCallPolicy.hangupData(action: action, state: state, callID: wireString(call["callId"])))
            return true
        default: return false
        }
    }
    private func notifyBusinessEnd(_ call: [String: Any], reason: String, captured: [String: Any]? = nil) {
        let settings = captured ?? configuration
        guard !wireString(call["msgId"]).isEmpty, !["remoteEnded", "remoteCancelled", "answeredElsewhere", "sessionChanged"].contains(reason) else { return }
        let caller = call["callerId"] as? String == settings["userId"] as? String
        guard let action = NuwaxVoipCallPolicy.businessEndAction(caller: caller, state: wireString(call["state"]), reason: reason),
              let base = settings["apiBaseUrl"] as? String, let url = URL(string: base + prefix + "/" + action) else { return }
        var body = businessBody(call)
        if caller { body["reason"] = reason == "timeout" ? "timeout" : "cancel" }
        else if reason == "busy" { body["reason"] = "busy" }
        var request = URLRequest(url: url, timeoutInterval: 4); request.httpMethod = "POST"
        request.setValue("Bearer \(settings["accessToken"] as? String ?? "")", forHTTPHeaderField: "Authorization"); request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try? JSONSerialization.data(withJSONObject: body); URLSession.shared.dataTask(with: request).resume()
    }

    private func adopt(_ value: [String: Any]) {
        guard let id = value["callId"] as? String, !terminal.contains(id), let user = configuration["userId"] as? String,
              value["callerId"] as? String == user || value["calleeId"] as? String == user else { return }
        if value["callerId"] as? String == user && value["callerDeviceId"] as? String != configuration["deviceId"] as? String { return }
        if let previous = snapshot {
            if previous["callId"] as? String != id && previous["state"] as? String != "ended" { return }
            if previous["callId"] as? String == id && (previous["version"] as? Int ?? 0) >= (value["version"] as? Int ?? 0) { return }
        }
        let previousPreparation = snapshot?["callId"] as? String == id ? snapshot?["prepareExpiresAt"] as? Double : nil
        let state = value["state"] as? String ?? ""
        if state == "ringing" && (value["expiresAt"] as? Double ?? 0) <= Date().timeIntervalSince1970 * 1000 { return }
        let ranks = ["ringing", "connecting", "active", "ended"]
        guard let rank = ranks.firstIndex(of: state), (value["version"] as? Int ?? 0) > 0 else { return }
        if let previous = snapshot, previous["callId"] as? String == id, let oldRank = ranks.firstIndex(of: previous["state"] as? String ?? ""), rank < oldRank { return }
        let caller = value["callerId"] as? String == user && value["callerDeviceId"] as? String == configuration["deviceId"] as? String
        let previousState = snapshot?["state"] as? String
        if snapshot?["callId"] as? String != id {
            microphone = true; camera = value["mediaType"] as? String == "video"
            mediaIssues.removeAll()
            audioInterrupted = false; chosenAudioRoute = nil; defaultAudioRoutePending = false
        }
        snapshot = value; observeHistory(value); emitSnapshot(value)
        if state != "ringing" { stopRingback() }
        if caller && state != previousState && (state == "connecting" || state == "active") {
            checkOutgoingAudioSession()
        }
        updateProximity()
        if state == "ended" { finish(); return }
        expiryTask?.cancel(); expiryTask = nil
        if state == "ringing" || state == "connecting" {
            let preparing = business && state == "ringing" && value["callerId"] as? String == user && wireString(value["msgId"]).isEmpty
            let limit = preparing || state == "connecting" ? 30000.0 : (business ? 60000.0 : 45000.0)
            let now = Date().timeIntervalSince1970 * 1000
            let deadline = preparing ? (previousPreparation ?? now + NuwaxVoipCallPolicy.prepareTimeout)
                : (value[state == "ringing" ? "expiresAt" : "connectExpiresAt"] as? Double ?? (now + limit))
            if preparing { snapshot?["prepareExpiresAt"] = deadline }
            expiryTask = Task { @MainActor in
                do { try await Task.sleep(nanoseconds: UInt64(max(0, min(limit, deadline - now)) * 1_000_000)) } catch { return }
                if self.snapshot?["callId"] as? String == id && self.snapshot?["state"] as? String == state { self.finish(!preparing && state == "ringing" ? "timeout" : "connectionTimeout") }
            }
        }
        let accepted = value["acceptedDeviceId"] as? String ?? ""
        if value["calleeId"] as? String == user && !accepted.isEmpty && accepted != configuration["deviceId"] as? String { finish("answeredElsewhere"); return }
        if state == "ringing", !caller, UIApplication.shared.applicationState == .background {
            notifyRingingCall(value)
        }
        if (state != "ringing" || (business && caller)) && (caller || accepted == configuration["deviceId"] as? String) { connectMedia(value) }
    }
    private nonisolated static func invitationNotificationSound() -> UNNotificationSound {
        UNNotificationSound(named: UNNotificationSoundName(rawValue: "nuwax_voip_ring.caf"))
    }
    private func notifyRingingCall(_ call: [String: Any]) {
        guard let id = call["callId"] as? String else { return }
        let content = UNMutableNotificationContent()
        content.title = configuration["callLabel"] as? String ?? "Nuwax"
        content.body = call["displayName"] as? String ?? ""
        content.sound = Self.invitationNotificationSound()
        content.userInfo = ["callId": id]
        UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: "voip-\(id)", content: content, trigger: nil))
    }
    private func action(_ action: String, answerMediaType: String = "audio") async -> Bool {
        guard let value = snapshot, let id = value["callId"] as? String else { return false }
        let run = generation, token = configuration["accessToken"] as? String
        if business { return await businessAction(action, media: answerMediaType) }
        if ["end", "cancel", "reject"].contains(action) {
            finish(NuwaxVoipCallPolicy.endReason(action: action, state: wireString(value["state"]), callee: value["calleeId"] as? String == configuration["userId"] as? String))
            return true
        }
        if action == "accept" && !microphonePermission { emit("error", ["code": "CALL_PERMISSION_REQUIRED"]); return false }
        do {
            let result = try await request("/\(id)/actions", body: ["action": action, "actionId": UUID().uuidString, "answerMediaType": answerMediaType])
            guard snapshot?["callId"] as? String == id else { return false }
            adopt(result); return true
        } catch {
            guard run == generation, token == configuration["accessToken"] as? String, snapshot?["callId"] as? String == id else { return false }
            if action != "ready" { finish("failed") }
            emit("error", ["code": "CALL_ACTION_FAILED"]); return false
        }
    }
    private var microphonePermission: Bool { AVCaptureDevice.authorizationStatus(for: .audio) == .authorized }
    private func connectMedia(_ value: [String: Any]) {
        guard let id = value["callId"] as? String, id != mediaId else { return }
        mediaId = id; connected = false; peerReady = false; readySent = false
        cancelRemoteLeft(); everHadRemote = false
        let run = generation
        let preferSpeaker = value["mediaType"] as? String == "video"
        defaultAudioRoutePending = !audioRouteChosen
        if defaultAudioRoutePending { emit("audioRoutePending", ["enabled": true]) }
        mediaTask = Task { @MainActor in
            var failureStage = "credentials"
            do {
                if value["mediaType"] as? String != "video" { self.camera = false }
                let credentials = try await (self.business ? self.businessCredentials(value) : self.request("/\(id)/credentials", body: [:]))
                guard !Task.isCancelled, run == self.generation, self.snapshot?["callId"] as? String == id, !self.terminal.contains(id) else { return }
                let signal = credentials["serverUrl"] as? String ?? ""
                guard signal.hasPrefix("wss://") || (self.configuration["development"] as? Bool == true && signal.hasPrefix("ws://")) else { throw VoipError.invalid }
                self.acquireCallAudio()
                if !self.audioRouteChosen { AudioManager.shared.isSpeakerOutputPreferred = preferSpeaker }
                // LiveKit's default background suspension mutes the publication for the peer.
                let next = Room(delegate: self, roomOptions: RoomOptions(suspendLocalVideoTracksInBackground: !preferSpeaker))
                self.room = next
                failureStage = "connect"
                try await next.connect(url: credentials["serverUrl"] as? String ?? "", token: credentials["participantToken"] as? String ?? "")
                guard !Task.isCancelled, self.room === next, run == self.generation, self.snapshot?["callId"] as? String == id, !self.terminal.contains(id) else { await next.disconnect(); return }
                self.observeRemotePresence(next)
                failureStage = "audioSession"
                try self.configureCallAudioSession()
                try AVAudioSession.sharedInstance().setActive(true)
                self.audioActive = true; self.updateAudioEngine()
                self.trace("app call audio activated")
                guard !Task.isCancelled, self.room === next, run == self.generation, self.snapshot?["callId"] as? String == id else { await next.disconnect(); return }
                self.applyDefaultAudioRoute(preferSpeaker: preferSpeaker)
                self.connected = true; self.emit("connected"); self.emitAudioRoutes(); self.refreshViews(); self.announceMediaReady()
                Task { @MainActor in
                    guard run == self.generation, self.room === next, self.snapshot?["callId"] as? String == id, self.microphone else { return }
                    await self.setMicrophone(true)
                }
                Task { @MainActor in
                    guard run == self.generation, self.room === next, self.snapshot?["callId"] as? String == id,
                          self.camera, UIApplication.shared.applicationState == .active else { return }
                    await self.setCamera(true)
                }
                if self.defaultAudioRoutePending {
                    Task { @MainActor in
                        try? await Task.sleep(nanoseconds: 300_000_000)
                        guard run == self.generation, self.snapshot?["callId"] as? String == id,
                              self.room === next, !self.terminal.contains(id) else { return }
                        // Starting media can change the route after audio session activation.
                        self.applyDefaultAudioRoute(preferSpeaker: preferSpeaker)
                        self.emitAudioRoutes()
                        self.defaultAudioRoutePending = false
                        self.emit("audioRoutePending", ["enabled": false])
                    }
                }
                if self.business {
                    Task { @MainActor in
                        guard run == self.generation, self.snapshot?["callId"] as? String == id else { return }
                        do { try await self.mediaJoined() }
                        catch {
                            if run == self.generation && self.snapshot?["callId"] as? String == id {
                                let failure = error as NSError
                                NSLog("[NuwaxVoipMedia] stage=invite domain=%@ code=%ld", failure.domain, failure.code)
                                self.finish("mediaFailed")
                            }
                        }
                    }
                }
                self.maybeReady()
            } catch {
                if run == self.generation && !self.terminal.contains(id) {
                    let failure = error as NSError
                    NSLog("[NuwaxVoipMedia] stage=%@ domain=%@ code=%ld", failureStage, failure.domain, failure.code)
                    self.finish("mediaFailed")
                }
            }
        }
    }
    private func maybeReady() {
        if connected && peerReady && !readySent, let id = snapshot?["callId"] as? String {
            readySent = true; let run = generation
            if snapshot?["mediaType"] as? String == "audio" {
                UIImpactFeedbackGenerator(style: .medium).impactOccurred()
            }
            Task { guard run == self.generation, self.snapshot?["callId"] as? String == id else { return }; _ = await self.action("ready") }
        }
    }
    private func cancelRemoteLeft() {
        remoteLeftToken = nil; remoteLeftTask?.cancel(); remoteLeftTask = nil
    }
    private func isCallPeer(_ identity: String?) -> Bool {
        guard let call = snapshot, let identity else { return false }
        let localID = configuration["userId"] as? String
        let peerID = wireString(call[(call["callerId"] as? String == localID) ? "calleeId" : "callerId"])
        let parts = identity.split(separator: ":", omittingEmptySubsequences: false)
        return !peerID.isEmpty && parts.count == 3 && parts[1] == peerID
    }
    private func markPeerReady() {
        guard !peerReady else { return }
        stopRingback()
        peerReady = true; emit("peerMediaReady"); maybeReady()
    }
    fileprivate func observeRemotePresence(_ target: Room) {
        guard business, room === target, let id = snapshot?["callId"] as? String else { return }
        if target.remoteParticipants.values.contains(where: { isCallPeer($0.identity?.stringValue) }) {
            everHadRemote = true; cancelRemoteLeft()
            markPeerReady()
            return
        }
        guard everHadRemote, remoteLeftTask == nil else { return }
        let token = UUID(), run = generation
        remoteLeftToken = token
        remoteLeftTask = Task { @MainActor in
            defer { if self.remoteLeftToken == token { self.remoteLeftTask = nil; self.remoteLeftToken = nil } }
            while !Task.isCancelled, self.room === target, run == self.generation, self.snapshot?["callId"] as? String == id {
                do { try await Task.sleep(nanoseconds: NuwaxVoipCallPolicy.remoteLeftGrace) } catch { return }
                guard !Task.isCancelled else { return }
                if target.remoteParticipants.values.contains(where: { self.isCallPeer($0.identity?.stringValue) }) { return }
                if NuwaxVoipCallPolicy.shouldFinishRemoteLeft(everHadRemote: self.everHadRemote, remoteCount: 0,
                    reconnecting: target.connectionState == .reconnecting || self.reconnectTask != nil, graceElapsed: true) {
                    self.finish("remoteEnded", notifyRemote: false); return
                }
            }
        }
    }
    fileprivate func announceMediaReady() {
        guard connected, let target = room, let id = snapshot?["callId"] as? String,
              let data = try? JSONSerialization.data(withJSONObject: ["v": 1, "type": "ready", "callId": id,
                "micIssue": mediaIssues["localMicIssue"] ?? "", "cameraIssue": mediaIssues["localCameraIssue"] ?? ""]) else { return }
        let run = generation
        Task {
            guard run == self.generation, self.room === target, self.snapshot?["callId"] as? String == id else { return }
            try? await target.localParticipant.publish(data: data, options: DataPublishOptions(topic: NuwaxVoipCallPolicy.readyTopic, reliable: true))
        }
    }
    private func setMediaIssue(_ device: String, _ value: String) {
        let issue = ["missing", "denied", "unreadable", "failed"].contains(value) ? value : ""
        guard mediaIssues[device, default: ""] != issue else { return }
        mediaIssues[device] = issue.isEmpty ? nil : issue
        emit(device, ["code": issue])
    }
    private func captureIssue(_ kind: AVMediaType, error: Error) -> String {
        let detail = error as NSError
        NSLog("[NuwaxVoipMedia] capture=%@ domain=%@ code=%ld", kind.rawValue, detail.domain, detail.code)
        if AVCaptureDevice.authorizationStatus(for: kind) != .authorized { return "denied" }
        if kind == .video && AVCaptureDevice.default(for: .video) == nil { return "missing" }
        if kind == .audio && !AVAudioSession.sharedInstance().isInputAvailable { return "missing" }
        return "failed"
    }
    @discardableResult fileprivate func setMicrophone(_ enabled: Bool) async -> Bool {
        let target = room, id = snapshot?["callId"] as? String, run = generation
        let priorIssue = mediaIssues["localMicIssue"]
        var issue = ""
        if enabled && AVCaptureDevice.authorizationStatus(for: .audio) != .authorized { issue = "denied" }
        else if enabled && target != nil && audioActive && !AVAudioSession.sharedInstance().isInputAvailable { issue = "missing" }
        else {
            do {
                if enabled && priorIssue != nil && audioActive && !audioInterrupted {
                    try AudioManager.shared.setEngineAvailability(.default)
                }
                let publication = try await target?.localParticipant.setMicrophone(enabled: enabled)
                if enabled && target != nil && publication == nil { issue = "failed" }
            }
            catch { issue = captureIssue(.audio, error: error) }
        }
        guard !Task.isCancelled, run == generation, snapshot?["callId"] as? String == id, room === target else {
            try? await target?.localParticipant.setMicrophone(enabled: false); return false
        }
        if issue.isEmpty { microphone = enabled }
        if enabled {
            setMediaIssue("localMicIssue", issue)
            if priorIssue != nil || !issue.isEmpty { updateAudioEngine(reportState: false) }
            announceMediaReady()
        }
        if enabled && !issue.isEmpty { microphone = false }
        emit("microphone", ["enabled": microphone]); return issue.isEmpty
    }
    private func setCamera(_ enabled: Bool) async {
        guard snapshot?["mediaType"] as? String == "video" else { return }
        let target = room, id = snapshot?["callId"] as? String, run = generation
        var issue = ""
        do {
            if enabled && AVCaptureDevice.authorizationStatus(for: .video) != .authorized { issue = "denied" }
            else if let update = NuwaxVoipClientPolicy.cameraPublicationUpdate(enabled: enabled,
                foreground: UIApplication.shared.applicationState == .active, keepWhenBackgrounded: true),
                let target {
                try await updateCameraPublication(update, in: target)
            }
        } catch { issue = captureIssue(.video, error: error) }
        if run != generation || snapshot?["callId"] as? String != id || room !== target {
            try? await target?.localParticipant.setCamera(enabled: false)
        }
        guard !Task.isCancelled, run == generation, snapshot?["callId"] as? String == id, room === target else { return }
        if issue.isEmpty { camera = enabled }
        if enabled { setMediaIssue("localCameraIssue", issue); announceMediaReady() }
        if enabled && !issue.isEmpty { camera = false }
        refreshViews(); emit("camera", ["enabled": camera])
    }

    private func updateCameraPublication(_ enabled: Bool, in target: Room) async throws {
        // The initial publish and camera controls may overlap while LiveKit creates its track.
        let pending = cameraPublicationTask
        let operation = Task { @MainActor [weak self, weak target] in
            _ = await pending?.result
            guard let self, let target, self.room === target, !Task.isCancelled else { return }
            if enabled && UIApplication.shared.applicationState != .active { return }
            guard enabled,
                  target.localParticipant.firstCameraPublication == nil else {
                try await target.localParticipant.setCamera(enabled: enabled)
                return
            }

            // Configure the capture session before publishing starts the camera.
            let track = await LocalVideoTrack.createCameraTrack()
            guard self.room === target, !Task.isCancelled, UIApplication.shared.applicationState == .active else { return }
            if let capturer = track.capturer as? CameraCapturer, capturer.isMultitaskingAccessSupported {
                capturer.isMultitaskingAccessEnabled = true
            }
            try await target.localParticipant.publish(videoTrack: track)
        }
        cameraPublicationTask = operation
        try await operation.value
    }

    private func switchCamera() async {
        guard camera, switchingCameraTrack == nil, UIApplication.shared.applicationState == .active,
              let target = room, target.localParticipant.isCameraEnabled(),
              let track = target.localParticipant.firstCameraVideoTrack as? LocalVideoTrack,
              let capturer = track.capturer as? CameraCapturer else { return }
        switchingCameraTrack = track
        emit("cameraSwitching", ["enabled": true])
        defer {
            if switchingCameraTrack === track {
                switchingCameraTrack = nil
                emit("cameraSwitching", ["enabled": false])
            }
        }
        do {
            let switched = try await capturer.switchCameraPosition()
            if !switched && room === target && camera && target.localParticipant.isCameraEnabled() {
                emit("error", ["code": "CALL_MEDIA_FAILED"])
            }
        } catch {
            if room === target && camera && target.localParticipant.isCameraEnabled() {
                emit("error", ["code": "CALL_MEDIA_FAILED"])
            }
        }
    }

    private func refreshViews() {
        let localTrack = camera && UIApplication.shared.applicationState == .active && room?.localParticipant.isCameraEnabled() == true
            ? room?.localParticipant.firstCameraVideoTrack : nil
        let peer = room?.remoteParticipants.values.first
        let remoteTrack = peer?.isCameraEnabled() == true ? peer?.firstCameraVideoTrack : nil
        let remoteVideoOn = remoteTrack != nil
        if remoteVideo != remoteVideoOn {
            remoteVideo = remoteVideoOn
            emit("remoteVideo", ["enabled": remoteVideoOn])
        }
        views.removeAll { $0.view == nil }
        for item in views {
            let track = item.local ? localTrack : remoteTrack
            item.view?.isHidden = track == nil
            item.view?.track = track
        }
        refreshVideoPictureInPicture(remoteTrack: remoteTrack)
    }

    private func refreshVideoPictureInPicture(remoteTrack: VideoTrack?) {
        guard room != nil, let id = snapshot?["callId"] as? String,
              snapshot?["mediaType"] as? String == "video" else {
            videoPictureInPicture.stop()
            return
        }
        let source = visibleCallPageID == id ? views.first { !$0.local && $0.view?.window != nil }?.view : nil
        videoPictureInPicture.update(source: source, track: remoteTrack)
    }

    fileprivate func finish(_ reason: String = "", notifyRemote: Bool = true, hangup: Data? = nil) {
        stopRingback()
        trace("call ending reason=\(reason.isEmpty ? "remoteState" : reason)")
        if notifyRemote && !reason.isEmpty && reason != "answeredElsewhere" && reason != "sessionChanged" { closeServerCall(reason) }
        if let id = snapshot?["callId"] as? String {
            history.end(callID: id, reason: reason.isEmpty ? (snapshot?["reason"] as? String ?? "ended") : reason, now: Date().timeIntervalSince1970 * 1000); saveHistory()
            rememberTerminal(id)
            UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: ["voip-\(id)"])
            UNUserNotificationCenter.current().removePendingNotificationRequests(withIdentifiers: ["voip-\(id)"])
        }
        expiryTask?.cancel(); expiryTask = nil
        mediaTask?.cancel(); mediaTask = nil; mediaId = ""
        cameraPublicationTask?.cancel(); cameraPublicationTask = nil
        reconnectTask?.cancel(); reconnectTask = nil; reconnectWindow.cancel()
        cancelRemoteLeft(); everHadRemote = false
        let old = room; room = nil; switchingCameraTrack = nil; refreshViews()
        audioActive = false; audioInterrupted = false; defaultAudioRoutePending = false
        let hadCallAudio = ownsCallAudio
        ownsCallAudio = false
        if hadCallAudio { try? AudioManager.shared.setEngineAvailability(.none) }
        let run = generation
        Task {
            if let old, let hangup {
                // 只保留旧房间的发送窗口，不能让网络阻塞本地结束或无限推迟离房。
                let send = Task {
                    try await old.localParticipant.publish(data: hangup,
                        options: DataPublishOptions(topic: NuwaxVoipCallPolicy.hangupTopic, reliable: true))
                }
                try? await Task.sleep(nanoseconds: 120_000_000)
                send.cancel()
            }
            await old?.disconnect()
            guard hadCallAudio, !self.ownsCallAudio else { return }
            if run == self.generation, self.snapshot == nil, self.room == nil {
                try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
            }
            // LiveKit's audio engine is shared with meetings in this process.
            AudioManager.shared.audioSession.isAutomaticConfigurationEnabled = true
            try? AudioManager.shared.setEngineAvailability(.default)
        }
        if !reason.isEmpty { emit("localEnded", ["reason": reason]) }
        snapshot = nil
        connected = false; peerReady = false; readySent = false
        visibleCallPageID = nil
        updateProximity()
    }
    private func closeServerCall(_ reason: String = "") {
        if business { if let call = snapshot { notifyBusinessEnd(call, reason: reason) }; return }
        if let call = snapshot, let id = call["callId"] as? String, let base = configuration["apiBaseUrl"] as? String, let url = URL(string: base + prefix + "/\(id)/actions") {
            var request = URLRequest(url: url, timeoutInterval: 4); request.httpMethod = "POST"
            request.setValue("Bearer \(configuration["accessToken"] as? String ?? "")", forHTTPHeaderField: "Authorization")
            request.setValue(configuration["deviceId"] as? String, forHTTPHeaderField: "X-Call-Device-Id")
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            let action = call["state"] as? String == "ringing" ? (call["calleeId"] as? String == configuration["userId"] as? String ? "reject" : "cancel") : "end"
            request.httpBody = try? JSONSerialization.data(withJSONObject: ["action": action, "actionId": UUID().uuidString])
            URLSession.shared.dataTask(with: request).resume()
        }
    }
    @discardableResult private func reset() -> Task<Bool, Never>? {
        let revocation = revokeLegacyPushRoute()
        legacyRouteRevocation = nil
        closeServerCall()
        generation += 1; imSocket?.cancel(with: .goingAway, reason: nil); imSocket = nil; stream?.cancel(); stream = nil; finish("sessionChanged")
        if !events.isEmpty { diagnostic("queue", "reset") }
        configuration = [:]; events = []; terminal = []; terminalOrder = []; diagnosticEnabled = false
        audioLifecycle?.stop(); audioLifecycle = nil; history = NuwaxVoipCallHistory(); historyStorage = nil
        UserDefaults.standard.removeObject(forKey: "nuwax-voip-install-session")
        SecItemDelete([kSecClass: kSecClassGenericPassword, kSecAttrService: service] as CFDictionary)
        return revocation
    }
    private func configureCallAudioSession() throws {
        try AVAudioSession.sharedInstance().setCategory(.playAndRecord, mode: .voiceChat, options: [.allowBluetooth])
    }
    // InnerAudioContext.play() changes the shared AVAudioSession. Play the bundled
    // ringtone in the session already owned by LiveKit without changing category or route.
    private func startRingback() {
        guard ringbackPlayer == nil, ownsCallAudio, connected, audioActive, !audioInterrupted,
              UIApplication.shared.applicationState != .background, let call = snapshot,
              let user = configuration["userId"] as? String, let device = configuration["deviceId"] as? String,
              NuwaxVoipClientPolicy.canPlayRingback(call: call, userID: user, deviceID: device,
                  now: Date().timeIntervalSince1970 * 1000, peerReady: peerReady, routePending: defaultAudioRoutePending)
        else { return }
        let url = Bundle.main.url(forResource: "nuwax_voip_ring", withExtension: "caf")
            ?? Bundle(for: NuwaxVoipBridge.self).url(forResource: "nuwax_voip_ring", withExtension: "caf")
        guard let url, let player = try? AVAudioPlayer(contentsOf: url) else {
            diagnostic("call_audio", "ringback_failed")
            return
        }
        player.numberOfLoops = -1
        guard player.play() else { diagnostic("call_audio", "ringback_failed"); return }
        ringbackPlayer = player
        diagnostic("call_audio", "ringback_started")
    }
    private func stopRingback() {
        guard let player = ringbackPlayer else { return }
        ringbackPlayer = nil
        player.stop()
        diagnostic("call_audio", "ringback_stopped")
    }
    private func checkOutgoingAudioSession() {
        guard ownsCallAudio, connected, audioActive, !audioInterrupted else { return }
        let session = AVAudioSession.sharedInstance()
        guard session.category != .playAndRecord || session.mode != .voiceChat else {
            diagnostic("call_audio", "voice_chat")
            return
        }
        diagnostic("call_audio", "session_changed")
        do {
            try configureCallAudioSession()
            try session.setActive(true)
            updateAudioEngine(reportState: false)
            let external = session.currentRoute.outputs.contains {
                $0.portType != .builtInReceiver && $0.portType != .builtInSpeaker
            }
            if let route = NuwaxVoipClientPolicy.routeAfterAudioRepair(chosen: chosenAudioRoute,
                externalOutput: external, availableInputs: session.availableInputs?.map { $0.uid } ?? []) {
                selectAudioRoute(route)
            } else {
                applyDefaultAudioRoute(preferSpeaker: snapshot?["mediaType"] as? String == "video")
                emitAudioRoutes()
            }
            diagnostic("call_audio", "session_restored")
        } catch {
            diagnostic("call_audio", "session_failed")
            emit("error", ["code": "CALL_AUDIO_ROUTE_UNAVAILABLE"])
        }
    }
    private func becameActive() {
        revokeLegacyPushRoute()
        guard snapshot != nil else { return }
        videoPictureInPicture.returnedToForeground()
        emitAudioRoutes()
        refreshCallAfterVisibilityChange()
    }
    private func enteredBackground() {
        stopRingback()
        if let call = snapshot, call["state"] as? String == "ringing",
           call["calleeId"] as? String == configuration["userId"] as? String {
            notifyRingingCall(call)
        }
        refreshCallAfterVisibilityChange()
    }
    private func refreshCallAfterVisibilityChange() {
        let isForeground = UIApplication.shared.applicationState == .active
        updateProximity(pageForeground: isForeground)
        guard let state = snapshot?["state"] as? String, state == "connecting" || state == "active" else { return }
        trace(isForeground ? "active call returned to foreground" : "active call entered background")
        guard snapshot?["mediaType"] as? String == "video", let target = room else { return }
        Task {
            guard self.room === target else { return }
            if let update = NuwaxVoipClientPolicy.cameraPublicationUpdate(enabled: self.camera,
                foreground: UIApplication.shared.applicationState == .active, keepWhenBackgrounded: true) {
                if update { await self.setCamera(true) }
                else { try? await self.updateCameraPublication(false, in: target) }
            }
            if self.room === target { self.refreshViews() }
        }
    }
    private func handleInterruption(began: Bool, resume: Bool, reason: UInt?) {
        guard ownsCallAudio, snapshot != nil else { return }
        trace("call audio interruption began=\(began) resume=\(resume) reason=\(reason.map(String.init) ?? "unknown")")
        if began {
            stopRingback()
            audioInterrupted = true
        } else if resume {
            do {
                try configureCallAudioSession()
                try AVAudioSession.sharedInstance().setActive(true)
                audioActive = true
                audioInterrupted = false
            } catch {
                audioActive = false
                trace("call audio session reactivation failed code=\((error as NSError).code)")
            }
        }
        updateAudioEngine()
    }
    private func acquireCallAudio() {
        guard !ownsCallAudio else { return }
        ownsCallAudio = true
        AudioManager.shared.audioSession.isAutomaticConfigurationEnabled = false
        // 尚在等待系统激活，不能把初始化状态误报为通话音频被中断。
        updateAudioEngine(reportState: false)
    }
    private func updateAudioEngine(reportState: Bool = true) {
        guard ownsCallAudio else { return }
        let id = snapshot?["callId"] as? String ?? ""
        let outgoing = snapshot?["callerId"] as? String == configuration["userId"] as? String
            && snapshot?["callerDeviceId"] as? String == configuration["deviceId"] as? String
        let enabled = NuwaxVoipClientPolicy.canRunAudio(state: snapshot?["state"] as? String, outgoing: outgoing,
            terminal: id.isEmpty || terminal.contains(id), active: audioActive, paused: false, interrupted: audioInterrupted)
        let availability = AudioEngineAvailability(isInputAvailable: enabled && mediaIssues["localMicIssue"] == nil,
                                                  isOutputAvailable: enabled)
        do {
            try AudioManager.shared.setEngineAvailability(availability)
            diagnostic("call_audio", enabled ? "engine_enabled" : "engine_disabled")
        }
        catch {
            diagnostic("call_audio", "engine_failed")
            trace("call audio engine transition failed enabled=\(enabled) code=\((error as NSError).code)")
            emit("error", ["code": "CALL_AUDIO_ROUTE_UNAVAILABLE"])
        }
        if reportState { emit("audioInterrupted", ["enabled": audioInterrupted || !audioActive]) }
        updateProximity()
    }
    private func applyDefaultAudioRoute(preferSpeaker: Bool) {
        guard audioActive, !audioRouteChosen else { return }
        let session = AVAudioSession.sharedInstance()
        let route = session.currentRoute
        let otherBuiltInPort: AVAudioSession.Port = preferSpeaker ? .builtInReceiver : .builtInSpeaker
        // Only switch between built-in outputs. Leave a routed headset with the system.
        guard !route.outputs.isEmpty, route.outputs.allSatisfy({ $0.portType == otherBuiltInPort }),
              route.inputs.allSatisfy({ $0.portType == .builtInMic }) else { return }
        do {
            if !preferSpeaker && session.categoryOptions.contains(.defaultToSpeaker) {
                try configureCallAudioSession()
            }
            try session.overrideOutputAudioPort(preferSpeaker ? .speaker : .none)
        } catch { trace("default audio route unavailable") }
    }
    private func selectAudioRoute(_ route: String) {
        let session = AVAudioSession.sharedInstance()
        do {
            if route == "speaker" || route == "earpiece" {
                AudioManager.shared.isSpeakerOutputPreferred = route == "speaker"
                try session.setPreferredInput(session.availableInputs?.first { $0.portType == .builtInMic })
                try session.overrideOutputAudioPort(route == "speaker" ? .speaker : .none)
                chosenAudioRoute = route
            } else {
                guard let input = session.availableInputs?.first(where: { $0.uid == route || (route == "bluetooth" && $0.portType == .bluetoothHFP) }) else { throw VoipError.invalid }
                AudioManager.shared.isSpeakerOutputPreferred = false
                try session.overrideOutputAudioPort(.none); try session.setPreferredInput(input)
                chosenAudioRoute = input.uid
            }
            emitAudioRoutes()
        } catch { emit("error", ["code": "CALL_AUDIO_ROUTE_UNAVAILABLE"]); emitAudioRoutes() }
    }
    private func updateProximity(pageForeground: Bool = true) {
        let phase = snapshot?["state"] as? String
        let id = snapshot?["callId"] as? String
        let shouldMonitor = pageForeground && UIApplication.shared.applicationState == .active &&
            id != nil && visibleCallPageID == id && (phase == "connecting" || phase == "active") &&
            snapshot?["mediaType"] as? String == "audio" && audioActive && !audioInterrupted &&
            AVAudioSession.sharedInstance().currentRoute.outputs.contains { $0.portType == .builtInReceiver }
        let device = UIDevice.current
        if device.isProximityMonitoringEnabled != shouldMonitor {
            device.isProximityMonitoringEnabled = shouldMonitor
        }
    }
    private func emitAudioRoutes() {
        updateProximity()
        guard snapshot != nil else { return }
        let session = AVAudioSession.sharedInstance()
        let route = session.currentRoute
        let speaker = route.outputs.contains { $0.portType == .builtInSpeaker }
        let receiver = route.outputs.contains { $0.portType == .builtInReceiver }
        let external = route.inputs.first { $0.portType != .builtInMic }
        let selected: String
        if speaker {
            selected = "speaker"
        } else if receiver {
            selected = "earpiece"
        } else {
            selected = external?.uid ?? (route.outputs.isEmpty ? "" : "headset")
        }
        var routes: [[String: String]] = [["id": "earpiece", "kind": "earpiece"], ["id": "speaker", "kind": "speaker"]]
        for input in session.availableInputs ?? [] where input.portType != .builtInMic {
            routes.append(["id": input.uid, "kind": input.portType == .bluetoothHFP ? "bluetooth" : "headset", "name": input.portName])
        }
        diagnostic("call_audio", speaker ? "route_speaker" : receiver ? "route_earpiece" :
            route.outputs.isEmpty ? "route_empty" : "route_external")
        emit("speaker", ["enabled": speaker]); emit("audioRoutes", ["routes": routes, "selected": selected])
    }
    private func observeHistory(_ value: [String: Any]) {
        guard historyStorage != nil, let id = value["callId"] as? String, let conv = value["convId"] as? String else { return }
        let outgoing = value["callerId"] as? String == configuration["userId"] as? String
        let now = Date().timeIntervalSince1970 * 1000
        let previous = history.records.first { $0.callId == id }
        history.observe(NuwaxVoipCallRecord(callId: id, convId: conv, peerId: value[outgoing ? "calleeId" : "callerId"] as? String ?? "",
            peerName: value[outgoing ? "calleeDisplayName" : "callerDisplayName"] as? String ?? "",
            direction: outgoing ? "outgoing" : "incoming", mediaType: value["mediaType"] as? String ?? "audio",
            startedAt: previous?.startedAt ?? now, connectedAt: connected && peerReady && value["state"] as? String == "active" ? now : 0))
        saveHistory()
    }
    private func emitHistory() { emit("history", ["records": history.records.map { $0.payload }]) }
    private func saveHistory() {
        if let data = history.encode(), historyStorage?.write(data) == false { emit("error", ["code": "CALL_SECURE_STORAGE_FAILED"]) }
        emitHistory()
    }
    private func beginReconnect(_ target: Room) {
        guard room === target, let id = snapshot?["callId"] as? String else { return }
        let run = generation
        reconnectWindow.begin(callID: id, generation: run, now: ProcessInfo.processInfo.systemUptime * 1000)
        emit("reconnecting")
        guard reconnectTask == nil else { return }
        let remaining = max(0, reconnectWindow.deadline - ProcessInfo.processInfo.systemUptime * 1000)
        reconnectTask = Task { @MainActor in
            do { try await Task.sleep(nanoseconds: UInt64(remaining * 1_000_000)) } catch { return }
            guard run == self.generation, self.room === target,
                  self.reconnectWindow.expired(callID: id, generation: run, now: ProcessInfo.processInfo.systemUptime * 1000) else { return }
            self.finish("reconnectTimeout")
        }
    }
    private func persist() {
        var stored = configuration
        stored["terminalCallIds"] = terminalOrder
        guard let data = try? JSONSerialization.data(withJSONObject: stored) else { return }
        if !NuwaxVoipSessionStorage.write(data, service: service) { emit("error", ["code": "CALL_SECURE_STORAGE_FAILED"]) }
    }
    private func rememberTerminal(_ id: String) {
        terminalOrder = NuwaxVoipCallPolicy.terminalHistory(terminalOrder + [id]); terminal = Set(terminalOrder)
        if !configuration.isEmpty { persist() }
    }
    private func restore() {
        trace("native restore requested")
        guard configuration.isEmpty, UserDefaults.standard.bool(forKey: "nuwax-voip-install-session") else { return }
        var result: CFTypeRef?
        let query: [CFString: Any] = [kSecClass: kSecClassGenericPassword, kSecAttrService: service, kSecReturnData: true, kSecMatchLimit: kSecMatchLimitOne]
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        if status == errSecSuccess, let data = result as? Data,
           let config = try? JSONSerialization.jsonObject(with: data) as? [String: Any] { trace("native session restored"); initialize(config) }
        else { trace("native session unavailable status=\(status)") }
    }
}

extension NuwaxVoipBridge: RoomDelegate {
    public nonisolated func room(_ room: Room, participantDidConnect participant: RemoteParticipant) {
        DispatchQueue.main.async { if self.room === room { self.observeRemotePresence(room); self.announceMediaReady() } }
    }
    public nonisolated func room(_ room: Room, participant: RemoteParticipant?, didReceiveData data: Data, forTopic topic: String, encryptionType: EncryptionType) {
        guard let participant else { return }
        DispatchQueue.main.async {
            guard self.room === room, let id = self.snapshot?["callId"] as? String else { return }
            let fromPeer = self.isCallPeer(participant.identity?.stringValue)
            if self.business && NuwaxVoipCallPolicy.isPeerHangup(data, topic: topic, callID: id, fromPeer: fromPeer) {
                self.finish("remoteEnded", notifyRemote: false)
                return
            }
            guard !self.business || fromPeer, NuwaxVoipCallPolicy.isPeerReady(data, topic: topic, callID: id) else { return }
            if let payload = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] {
                self.setMediaIssue("peerMicIssue", payload["micIssue"] as? String ?? "")
                self.setMediaIssue("peerCameraIssue", payload["cameraIssue"] as? String ?? "")
            }
            self.markPeerReady()
        }
    }
    public nonisolated func room(_ room: Room, participantDidDisconnect participant: RemoteParticipant) {
        DispatchQueue.main.async {
            if self.room === room { self.refreshViews() }
            self.observeRemotePresence(room)
        }
    }
    public nonisolated func room(_ room: Room, participant: RemoteParticipant, didSubscribeTrack publication: RemoteTrackPublication) {
        DispatchQueue.main.async { guard self.room === room else { return }; self.refreshViews()
            if publication.track is AudioTrack && (!self.business || self.isCallPeer(participant.identity?.stringValue)) {
                self.diagnostic("call_audio", "track_subscribed")
                self.markPeerReady()
            }
        }
    }
    public nonisolated func room(_ room: Room, participant: RemoteParticipant, didUnsubscribeTrack publication: RemoteTrackPublication) {
        DispatchQueue.main.async { if self.room === room { self.refreshViews() } }
    }
    public nonisolated func room(_ room: Room, participant: RemoteParticipant, didUnpublishTrack publication: RemoteTrackPublication) {
        DispatchQueue.main.async { if self.room === room { self.refreshViews() } }
    }
    public nonisolated func room(_ room: Room, participant: Participant, trackPublication: TrackPublication, didUpdateIsMuted isMuted: Bool) {
        guard trackPublication.source == .camera else { return }
        DispatchQueue.main.async { if self.room === room { self.refreshViews() } }
    }
    public nonisolated func room(_ room: Room, didStartReconnectWithMode reconnectMode: ReconnectMode) {
        DispatchQueue.main.async { self.beginReconnect(room); self.observeRemotePresence(room) }
    }
    public nonisolated func room(_ room: Room, didCompleteReconnectWithMode reconnectMode: ReconnectMode) {
        DispatchQueue.main.async { if self.room === room {
            self.reconnectTask?.cancel(); self.reconnectTask = nil; self.reconnectWindow.cancel()
            self.emit("connected"); self.announceMediaReady()
            self.refreshViews()
            self.observeRemotePresence(room)
        } }
    }
    public nonisolated func room(_ room: Room, didDisconnectWithError error: LiveKitError?) {
        DispatchQueue.main.async {
            guard self.room === room else { return }
            self.finish(self.snapshot?["state"] as? String == "active" ? "disconnected" : "mediaFailed")
        }
    }
}
private final class WeakVideoView {
    weak var view: VideoView?; let local: Bool
    init(_ view: VideoView, local: Bool) { self.view = view; self.local = local }
}
private enum VoipError: Error { case invalid }
