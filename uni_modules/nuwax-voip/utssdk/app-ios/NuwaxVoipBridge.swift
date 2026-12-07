import Foundation
import UIKit
import AVFoundation
import CallKit
import PushKit
import Security
import UserNotifications
@preconcurrency import LiveCommunicationKit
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
    private var systemPaused = false, audioInterrupted = false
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
    private var audioRouteChosen = false
    private var defaultAudioRoutePending = false
    private var visibleCallPageID: String?
    private var pushRegistry: PKPushRegistry?
    private var callUUIDs: [String: UUID] = [:]
    private struct PendingPush { let invitation: NuwaxVoipPushInvitation; var declined = false }
    private var pendingPushes: [UUID: PendingPush] = [:]
    /// Meeting ringing is a locator only: it never enters the 1:1 snapshot state machine.
    private var meetingPushUUIDs = Set<UUID>()
    private var meetingValidatedUUIDs = Set<UUID>()
    private var meetingInvites: [UUID: NuwaxVoipPushInvitation] = [:]
    private var meetingPasscodes: [UUID: String] = [:]
    private var pendingMeetingAccept: (uuid: UUID, invitation: NuwaxVoipPushInvitation, passcode: String)?
    private var meetingAcceptExpiry: Task<Void, Never>?
    private var pendingPushExpiry: [UUID: Task<Void, Never>] = [:]
    private var pushWork: [UUID: NuwaxVoipPushWork] = [:]
    private var pushRegistration: NuwaxVoipApnsRegistration?
    private var getuiBindingTask: Task<Void, Never>?
    private var getuiBinding: (token: Data, cid: String)?
    private var activityTestRoute: Any?
    private var activityTestEnabled: Bool {
        guard Bundle.main.object(forInfoDictionaryKey: "NuwaxActivityTest") as? Bool == true,
              configuration["apiBaseUrl"] as? String == "https://testagent.xspaceagi.com",
              configuration["pushBusinessEnvironment"] as? String == "test",
              let profileURL = Bundle.main.url(forResource: "embedded", withExtension: "mobileprovision"),
              let profile = try? Data(contentsOf: profileURL) else { return false }
        return NuwaxVoipClientPolicy.pushEnvironment(profile: profile, explicit: nil) == "development"
    }
    private var pushProvider: String { NuwaxVoipClientPolicy.pushProvider(info: Bundle.main.infoDictionary ?? [:]) }
    private var systemBridge: NuwaxSystemCalling?
    /// The push registry and the system bridge stay available for offline invitations.
    private var appManagedCallID: String?
    private var callSystem: NuwaxSystemCalling? { appManagedCallID == nil ? systemBridge : nil }
    private var pendingAppAnswerMedia: String?
    #if DEBUG
    private var systemDiagnostics: NuwaxVoipSystemDiagnostics?
    #endif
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
        DispatchQueue.main.async { shared.refreshGetuiPushRoute() }
    }
    @objc public nonisolated static func revokeBeforeLogout(_ completion: @escaping @Sendable (Bool) -> Void) {
        DispatchQueue.main.async {
            let revocation = shared.reset()
            Task { @MainActor in
                let released = await revocation?.value ?? true
                shared.trace("PushKit logout revoke acknowledged=\(released)")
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
    @objc public nonisolated static func drainEvents(_ scope: String) -> String {
        let read = { @MainActor () -> String in
            var result = shared.events; shared.events = []
            if let accept = shared.takePendingMeetingAccept(scope: scope) { result.append(accept) }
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
        events.append(event); if events.count > 256 { events.removeFirst(events.count - 256) }
    }
    private func emitSnapshot(_ value: [String: Any]) {
        var nativeIncoming = false
        var foregroundIncomingPage = false
        var systemRingingOnly = false
        let state = value["state"] as? String
        if let system = callSystem,
           value["calleeId"] as? String == configuration["userId"] as? String,
           state != "ended", let id = value["callId"] as? String {
            let presented = system.isPresented(uuid: uuid(id))
            // A failed system report must not open an ended-only incoming page.
            guard state != "ringing" || presented else { return }
            nativeIncoming = state == "ringing" && presented
            systemRingingOnly = nativeIncoming && system is NuwaxLegacySystemCalls
            foregroundIncomingPage = presented && !systemRingingOnly
        } else if appManagedCallID != nil, state == "ringing",
                  value["calleeId"] as? String == configuration["userId"] as? String {
            foregroundIncomingPage = true
        }
        // The App can also open the call after the system UI has already answered it.
        emit("snapshot", ["snapshot": value, "nativeIncomingUI": nativeIncoming,
                          "foregroundIncomingPage": foregroundIncomingPage, "systemRingingOnly": systemRingingOnly])
    }
    fileprivate func systemIncomingReady(_ uuid: UUID) {
        // Meeting invites have no business snapshot; they open the meeting page from the
        // accepted/rejected events instead.
        if meetingPushUUIDs.contains(uuid) { trace("meeting incoming ready"); return }
        guard validatedSystemUUID(uuid), let value = snapshot else { return }
        if value["state"] as? String == "ringing", let name = NuwaxVoipPushInvitation.systemCallerName(value) {
            systemBridge?.updateIncomingCallerName(name, uuid: uuid)
        }
        emitSnapshot(value)
        if let media = pendingAppAnswerMedia, value["state"] as? String == "ringing" {
            pendingAppAnswerMedia = nil
            systemBridge?.requestAnswer(uuid: uuid, mediaType: media)
        }
    }
    fileprivate func systemIncomingFailed(_ uuid: UUID, error: Error) {
        if meetingPushUUIDs.contains(uuid) {
            trace("meeting system report failed")
            clearMeeting(uuid)
            return
        }
        guard validatedSystemUUID(uuid) else { return }
        let failure = NuwaxVoipIncomingFailure(error)
        emit("error", ["code": failure.code]); finish(failure.reason)
    }
    private func executeOnMain(_ command: [String: Any]) {
        let operation = command["op"] as? String ?? ""
        if operation == "initialize" { initialize(command); return }
        if operation == "reset" { reset(); return }
        if operation == "meetingPushProof" {
            if #available(iOS 16.1, *), let activity = activityTestRoute as? NuwaxCallActivityTestRoute,
               let cid = command["cid"] as? String, let registrationId = command["registrationId"] as? String,
               let nonce = command["nonce"] as? String, activity.proof(cid: cid, registrationId: registrationId, nonce: nonce) { return }
            guard let route = storedPushDevice, route.cid == command["cid"] as? String,
                  route.registrationId == command["registrationId"] as? String,
                  let nonce = command["nonce"] as? String else { return }
            updateMeetingPushRoute(route, action: "confirm", nonce: nonce)
            return
        }
        if operation == "meetingPushPreference" {
            guard command["userId"] as? String == configuration["userId"] as? String,
                  command["apiBaseUrl"] as? String == configuration["apiBaseUrl"] as? String,
                  let enabled = command["enabled"] as? Bool else { return }
            configuration["meetingInvitePushEnabled"] = enabled
            persist()
            if #available(iOS 16.1, *), activityTestEnabled {
                if enabled { startActivityTestRoute() }
                else { _ = (activityTestRoute as? NuwaxCallActivityTestRoute)?.stop(); activityTestRoute = nil }
                return
            }
            if let device = storedPushDevice {
                updateMeetingPushRoute(device, action: enabled ? "bind" : "unbind")
            }
            return
        }
        guard command["scope"] as? String == configuration["scope"] as? String else { return }
        let commandId = command["callId"] as? String ?? ""
        if ["action", "microphone", "camera", "speaker", "audioRoute", "switchCamera"].contains(operation), commandId != snapshot?["callId"] as? String { return }
        switch operation {
        case "reset": reset()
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
        case "dismissMeetingInvite":
            dismissMeetingInvite(roomName: command["roomName"] as? String ?? "")
        case "meetingInviteHandled":
            receiveSignal(["eventType": "meeting:invite-handled", "payload": ["inviteId": command["inviteId"] as? String ?? ""]])
        case "watch":
            if let value = command["snapshot"] as? [String: Any] {
                let id = value["callId"] as? String ?? ""
                let pending = pendingPushes.values.filter { !$0.declined }.map { $0.invitation.callId }
                guard NuwaxVoipCallPolicy.mayWatch(callID: id, currentID: snapshot?["callId"] as? String, pendingIDs: pending) else {
                    events.append(["type": "localEnded", "scope": configuration["scope"] as? String ?? "", "callId": id, "reason": "busy"])
                    if events.count > 256 { events.removeFirst(events.count - 256) }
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
                if action == "accept", let system = self.callSystem {
                    guard self.snapshot?["state"] as? String == "ringing" else { return }
                    let uuid = self.uuid(commandId)
                    if system.isPresented(uuid: uuid) { system.requestAnswer(uuid: uuid, mediaType: media) }
                    else { self.pendingAppAnswerMedia = media }
                } else {
                    await self.action(action, answerMediaType: media)
                }
            }
        case "microphone":
            let enabled = command["enabled"] as? Bool ?? false
            if let system = callSystem { system.requestMute(uuid: uuid(commandId), muted: !enabled) }
            else { Task { guard self.snapshot?["callId"] as? String == commandId else { return }; await self.setMicrophone(enabled) } }
        case "camera": Task { guard self.snapshot?["callId"] as? String == commandId else { return }; await self.setCamera(command["enabled"] as? Bool ?? false) }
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
        let reuseTransport = pushRegistration != nil && NuwaxVoipClientPolicy.sharesTransport(configuration, config)
        if !same && !configuration.isEmpty { reset() }
        let savedRegistration = same ? configuration["apnsRegistration"] : nil
        let savedRoutePaused = same ? configuration["pushRoutePaused"] : nil
        let savedRouteRevoked = same ? configuration["pushRouteRevoked"] : nil
        let savedActivityRegistration = same ? configuration["activityTestRegistrationId"] : nil
        configuration = config; configuration["pushProvider"] = pushProvider
        if configuration["activityTestRegistrationId"] == nil { configuration["activityTestRegistrationId"] = savedActivityRegistration }
        if !same {
            historyStorage = NuwaxVoipHistoryStorage(origin: base, userID: user)
            history = NuwaxVoipCallHistory(data: historyStorage?.read(), recoveringAt: Date().timeIntervalSince1970 * 1000)
        }
        if configuration["apnsRegistration"] == nil { configuration["apnsRegistration"] = savedRegistration }
        if configuration["pushRoutePaused"] == nil { configuration["pushRoutePaused"] = savedRoutePaused }
        if configuration["pushRouteRevoked"] == nil { configuration["pushRouteRevoked"] = savedRouteRevoked }
        if let mapping = config["systemUUIDs"] as? [String: String] { for (key, value) in mapping { if let id = UUID(uuidString: value) { callUUIDs[key] = id } } }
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
        #if DEBUG
        if systemDiagnostics == nil {
            systemDiagnostics = NuwaxVoipSystemDiagnostics(ownedUUIDs: { [weak self] in
                guard let self else { return [] }
                return Set(self.callUUIDs.values)
            })
        } else { systemDiagnostics?.report() }
        #endif
        // The UI bootstrap attaches a new scope after native cold-start restore.
        // Keep the already-authenticated connection for the same credentials.
        if activityTestEnabled {
            if !reuseTransport { configurePushRegistration() }
            pushRegistration?.stop(revoke: true); pushRegistration = nil
            if #available(iOS 16.1, *) { startActivityTestRoute() }
        } else if reuseTransport { pushRegistration?.replayState() }
        else { configurePushRegistration() }
        persist()
        UserDefaults.standard.set(true, forKey: "nuwax-voip-install-session")
        if !activityTestEnabled && systemBridge == nil {
            if #available(iOS 17.4, *) { systemBridge = NuwaxSystemCalls(owner: self) }
            else { systemBridge = NuwaxLegacySystemCalls(owner: self) }
        }
        if !activityTestEnabled && pushRegistry == nil {
            let registry = PKPushRegistry(queue: .main)
            registry.delegate = self
            pushRegistry = registry
            registry.desiredPushTypes = [.voIP]
        }
        if (!reuseTransport || getuiBindingTask == nil), let registry = pushRegistry,
           let token = registry.pushToken(for: .voIP) { updatePushToken(token, registry: registry) }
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

    @available(iOS 16.1, *)
    private func startActivityTestRoute() {
        guard activityTestEnabled, configuration["meetingInvitePushEnabled"] as? Bool == true else { return }
        let settings = configuration
        let request: NuwaxCallActivityTestRoute.Request = { [weak self] body in
            guard let self else { throw VoipError.invalid }
            return try await self.meetingCloudRequest(body, config: settings)
        }
        if let route = activityTestRoute as? NuwaxCallActivityTestRoute {
            route.updateRequest(request); route.refresh(); return
        }
        let registration = configuration["activityTestRegistrationId"] as? String ?? UUID().uuidString.lowercased()
        configuration["activityTestRegistrationId"] = registration
        persist()
        let route = NuwaxCallActivityTestRoute(registrationId: registration, request: request)
        activityTestRoute = route
        route.refresh()
    }

    private func configurePushRegistration() {
        pushRegistration?.stop(revoke: false)
        let run = generation, settings = configuration, provider = pushProvider
        let restored = (settings["apnsRegistration"] as? [String: Any]).flatMap { NuwaxVoipApnsDevice(stored: $0) }
        let transport: NuwaxVoipApnsRegistration.Transport = { [weak self] body in
            guard let self else { throw VoipError.invalid }
            if body["iosVoip"] != nil {
                return try await self.request("/api/instant-message/devices", body: body, absolute: true, captured: settings)
            }
            return try await self.request("/devices", body: body, captured: settings)
        }
        if let restored, restored.provider != provider {
            NuwaxVoipApnsRegistration(restored: restored, transport: transport, changed: { _, _ in }).stop(revoke: true)
            configuration.removeValue(forKey: "apnsRegistration")
            configuration.removeValue(forKey: "pushRoutePaused")
            configuration.removeValue(forKey: "pushRouteRevoked")
        }
        pushRegistration = NuwaxVoipApnsRegistration(restored: restored?.provider == provider ? restored : nil, transport: transport, changed: { [weak self] state, ready in
            guard let self, run == self.generation else { return }
            self.trace("PushKit registration state=\(state) senderReady=\(ready)")
            self.emit("pushRegistration", ["provider": provider, "state": state, "nativePush": ready])
            if ready, UIApplication.shared.applicationState == .active, let device = self.storedPushDevice {
                self.updateMeetingPushRoute(device, action: "bind")
            }
        })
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

    @discardableResult private func updateMeetingPushRoute(_ device: NuwaxVoipApnsDevice, action: String, nonce: String = "") -> Task<Bool, Never>? {
        guard let cid = device.cid, let endpoint = configuration["meetingInviteCloudUrl"] as? String,
              !endpoint.isEmpty, action == "unbind" || configuration["meetingInvitePushEnabled"] as? Bool == true else { return nil }
        let settings = configuration
        let run = generation
        let body = ["meetingAction": action, "cid": cid, "registrationId": device.registrationId,
                    "environment": device.environment, "nonce": nonce]
        return Task { @MainActor in
            if action != "unbind", (generation != run || storedPushDevice != device) { return false }
            do {
                let result = try await meetingCloudRequest(body, config: settings)
                let registered = result["registered"] as? Bool == true
                trace("meeting push route action=\(action) registered=\(registered)")
                if action != "unbind", registered,
                   generation != run || configuration["meetingInvitePushEnabled"] as? Bool != true {
                    var revoke = body
                    revoke["meetingAction"] = "unbind"
                    _ = try? await meetingCloudRequest(revoke, config: settings)
                    return false
                }
                return action == "unbind" ? !registered : registered
            } catch {
                trace("meeting push route action=\(action) unavailable")
                return false
            }
        }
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
        stream?.cancel(); if business { startImStream(); return }; let run = generation; let config = configuration
        stream = Task { @MainActor in
            var cursor = ""
            while !Task.isCancelled && run == self.generation {
                do {
                    guard let url = URL(string: (config["apiBaseUrl"] as? String ?? "") + self.prefix + "/events") else { return }
                    var request = URLRequest(url: url); request.timeoutInterval = 60
                    request.setValue("Bearer \(config["accessToken"] as? String ?? "")", forHTTPHeaderField: "Authorization")
                    request.setValue(config["deviceId"] as? String, forHTTPHeaderField: "X-Call-Device-Id")
                    request.setValue(cursor, forHTTPHeaderField: "Last-Event-ID")
                    let (bytes, response) = try await URLSession.shared.bytes(for: request)
                    if Task.isCancelled { return }
                    if let status = (response as? HTTPURLResponse)?.statusCode, status == 401 || status == 403 {
                        if config["accessToken"] as? String != self.configuration["accessToken"] as? String { return }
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
    private func frame(_ op: Int, _ body: [String: Any] = [:]) -> String {
        let data = try? JSONSerialization.data(withJSONObject: ["v": 1, "op": op, "reqId": UUID().uuidString, "ts": Int64(Date().timeIntervalSince1970 * 1000), "body": body])
        return String(data: data ?? Data(), encoding: .utf8) ?? ""
    }
    /** Separate IM tab keeps the app's ordinary device route and push registration intact. */
    private func startImStream() {
        let run = generation, config = configuration
        stream = Task { @MainActor in
            var retry: UInt64 = 1_000_000_000
            while !Task.isCancelled && run == self.generation {
                let base = (config["apiBaseUrl"] as? String ?? "").replacingOccurrences(of: "https://", with: "wss://").replacingOccurrences(of: "http://", with: "ws://")
                guard let url = URL(string: base + "/instant-message/ws") else { return }
                let socket = URLSession.shared.webSocketTask(with: url, protocols: ["im-v1"]); self.imSocket = socket
                self.trace("control opening")
                socket.resume()
                var heartbeat: Task<Void, Never>?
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
                            self.trace("control authenticated")
                            handshake.cancel(); heartbeat?.cancel(); retry = 1_000_000_000
                            let interval = UInt64(max(5, min(60, body["heartbeatInterval"] as? Int ?? 30))) * 1_000_000_000
                            heartbeat = Task { @MainActor in
                                while !Task.isCancelled {
                                    do { try await Task.sleep(nanoseconds: interval); try await socket.send(.string(self.frame(2000))); socket.sendPing { error in if error != nil { socket.cancel(with: .goingAway, reason: nil) } } }
                                    catch { socket.cancel(with: .goingAway, reason: nil); return }
                                }
                            }
                        case 1002, 9000:
                            rejected = true; self.trace("control rejected")
                            if config["accessToken"] as? String == self.configuration["accessToken"] as? String {
                                self.invalidateSession((env["op"] as? Int) == 9000 ? "sessionReplaced" : "sessionExpired")
                            }
                            socket.cancel(with: .normalClosure, reason: nil)
                        case 3002:
                            let type = body["msgType"] as? String
                            if type == "voip" || (type == "meeting_invite" && UIApplication.shared.applicationState == .background) {
                                try await socket.send(.string(self.frame(3003, ["convId": self.wireString(body["convId"]), "seq": body["seq"] ?? 0])))
                                guard run == self.generation, self.imSocket === socket else { break receive }
                                if type == "meeting_invite" { self.receiveBackgroundMeeting(body) }
                                else { await self.receiveInvitation(body) }
                            }
                        case 3007: self.receiveSignal(body)
                        default: break
                        }
                        if rejected { break }
                    }
                } catch { self.trace("control connection failed") }
                handshake.cancel(); heartbeat?.cancel(); socket.cancel(with: .goingAway, reason: nil)
                if self.imSocket === socket { self.imSocket = nil }
                if rejected || Task.isCancelled { return }
                try? await Task.sleep(nanoseconds: retry); retry = min(30_000_000_000, retry * 2)
            }
        }
    }
    private func receiveBackgroundMeeting(_ message: [String: Any]) {
        guard UIApplication.shared.applicationState == .background,
              let invitation = NuwaxVoipPushInvitation(meetingMessage: message, userId: wireString(configuration["userId"]),
                  now: Date().timeIntervalSince1970 * 1000) else { return }
        presentBackgroundMeeting(invitation, passcode: (message["body"] as? [String: Any])?["passcode"] as? String ?? "")
    }
    private func presentBackgroundMeeting(_ invitation: NuwaxVoipPushInvitation, passcode: String) {
        guard snapshot == nil, let system = systemBridge,
              !terminal.contains(invitation.systemKey) else { return }
        let systemUUID = uuid(invitation.systemKey)
        guard meetingInvites[systemUUID] == nil, pendingPushes[systemUUID] == nil else { return }
        meetingPushUUIDs.insert(systemUUID)
        meetingInvites[systemUUID] = invitation
        meetingValidatedUUIDs.insert(systemUUID)
        meetingPasscodes[systemUUID] = passcode
        expirePendingPush(systemUUID, invitation: invitation)
        trace("background meeting invitation received from IM")
        system.register(invitation.report(labels: configuration["labels"] as? [String: Any] ?? [:]), uuid: systemUUID, incoming: true)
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
    private func adoptBusinessInvitation(_ invitation: [String: Any]) {
        guard let id = invitation["callId"] as? String, !terminal.contains(id) else { return }
        var next = invitation
        if let uuid = callUUIDs[id], let pending = pendingPushes[uuid], !pending.declined,
           let updated = pending.invitation.backfillCallerAvatar(next, now: Date().timeIntervalSince1970 * 1000) {
            next = updated
        }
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

        // Resolve App UI artwork after reporting the call. The system Handle has no avatar field.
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
            if UIApplication.shared.applicationState == .background {
                presentBackgroundMeeting(invitation, passcode: payload["passcode"] as? String ?? "")
            } else if meetingInvites[uuid(invitation.systemKey)] == nil {
                emit("meetingInviteSignal", ["event": event])
            }
            return
        }
        if type == "meeting:invite-handled" {
            let msg = wireString(payload["msgId"]), invite = wireString(payload["inviteId"])
            if !invite.isEmpty { rememberTerminal(NuwaxVoipPushInvitation.meetingSystemKey(invite)) }
            let matches = meetingInvites.compactMap { uuid, value -> UUID? in
                if !msg.isEmpty && value.msgId == msg { return uuid }
                if !invite.isEmpty && value.inviteId == invite { return uuid }
                return nil
            }
            for uuid in matches {
                if let value = meetingInvites[uuid] { rememberTerminal(value.systemKey) }
                clearMeeting(uuid); removePendingPush(uuid); systemBridge?.end(uuid: uuid)
            }
            emit("meetingInviteSignal", ["event": event])
            return
        }
        let isAnswer = type == "voip:answered"
        guard isAnswer || ["voip:cancel", "voip:timeout", "voip:decline"].contains(type) else { return }
        trace("control signal received type=\(type)")
        let id = wireString(payload["callId"])
        let conv = wireString(payload["convId"])
        let msg = wireString(payload["msgId"])
        guard !conv.isEmpty else { return }
        let user = configuration["userId"] as? String
        let answeredByCurrentUser = wireString(payload["userId"]) == user
        if let call = snapshot, wireString(call["convId"]) == conv,
           NuwaxVoipCallPolicy.matches(signalID: id, messageID: msg, callID: wireString(call["callId"]), callMessageID: wireString(call["msgId"])) {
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
        guard snapshot?["callId"] as? String != id, !isAnswer || answeredByCurrentUser else { return }
        let matchingPushes = pendingPushes.filter { _, pending in
            pending.invitation.matchesCallSignal(callID: id, conversationID: conv, messageID: msg)
        }
        for (key, pending) in matchingPushes {
            trace("control signal matched pending push type=\(type)")
            rememberTerminal(pending.invitation.callId)
            removePendingPush(key)
            systemBridge?.end(uuid: key)
        }
        if matchingPushes.isEmpty {
            trace("control signal unmatched type=\(type)")
            // A signal can precede the invitation. Do not mark a known UUID from a different conversation as ended.
            if !id.isEmpty && !pendingPushes.values.contains(where: { $0.invitation.callId == id }) { rememberTerminal(id) }
        }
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
            finish(action == "busy" ? "busy" : NuwaxVoipCallPolicy.endReason(action: action, state: wireString(call["state"]), callee: call["calleeId"] as? String == configuration["userId"] as? String)); return true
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
        if snapshot?["callId"] as? String != id {
            let hasSystemInvitation = callUUIDs[id].map { pendingPushes[$0] != nil } ?? false
            var supportsOptionalReports = false
            #if compiler(>=6.3)
            if #available(iOS 26.4, *) { supportsOptionalReports = true }
            #endif
            let appOwnsCall = activityTestEnabled || NuwaxVoipClientPolicy.prefersAppCall(business: business,
                foreground: UIApplication.shared.applicationState == .active, outgoing: caller,
                supportsOptionalReports: supportsOptionalReports, hasSystemInvitation: hasSystemInvitation)
            appManagedCallID = appOwnsCall ? id : nil
            trace(appOwnsCall ? "single call owned by app" : "single call uses system presentation")
            microphone = true; camera = value["mediaType"] as? String == "video"
            mediaIssues.removeAll()
            systemPaused = false; audioInterrupted = false; audioRouteChosen = false; defaultAudioRoutePending = false
        }
        snapshot = value; observeHistory(value); emitSnapshot(value)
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
        if state == "ringing" {
            if let system = callSystem {
                system.register(value, uuid: uuid(id), incoming: !caller)
            } else if !caller && UIApplication.shared.applicationState != .active {
                let content = UNMutableNotificationContent(); content.title = "Nuwax"; content.body = value["displayName"] as? String ?? ""; content.sound = .default
                content.userInfo = ["callId": id]
                UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: "voip-\(id)", content: content, trigger: nil))
            }
        }
        if (state != "ringing" || (business && caller)) && (caller || accepted == configuration["deviceId"] as? String) { connectMedia(value) }
    }
    fileprivate func action(_ action: String, answerMediaType: String = "audio") async -> Bool {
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
                let keepCameraPublication = preferSpeaker && self.appManagedCallID == id
                // LiveKit's default background suspension mutes the publication for the peer.
                let next = Room(delegate: self, roomOptions: RoomOptions(suspendLocalVideoTracksInBackground: !keepCameraPublication))
                self.room = next
                failureStage = "connect"
                try await next.connect(url: credentials["serverUrl"] as? String ?? "", token: credentials["participantToken"] as? String ?? "")
                guard !Task.isCancelled, self.room === next, run == self.generation, self.snapshot?["callId"] as? String == id, !self.terminal.contains(id) else { await next.disconnect(); return }
                self.observeRemotePresence(next)
                if let system = self.callSystem {
                    system.mediaConnected(uuid: self.uuid(id))
                    for _ in 0..<100 {
                        if self.audioActive || Task.isCancelled { break }
                        try await Task.sleep(nanoseconds: 50_000_000)
                    }
                    if !self.audioActive && !Task.isCancelled && run == self.generation && self.room === next && self.snapshot?["callId"] as? String == id {
                        self.trace("system audio activation timed out")
                        self.emit("error", ["code": "CALL_AUDIO_ROUTE_UNAVAILABLE"])
                        self.finish("systemUnavailable")
                        return
                    }
                } else {
                    failureStage = "audioSession"
                    try self.configureCallAudioSession()
                    try AVAudioSession.sharedInstance().setActive(true)
                    self.audioActive = true; self.updateAudioEngine()
                    self.trace("app call audio activated")
                }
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
                        // Starting media can change the route after the system activates the audio session.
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
            if let system = callSystem { system.peerMediaReady(uuid: uuid(id)) }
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
                if enabled && priorIssue != nil && audioActive && !audioInterrupted && !systemPaused {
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
        let keepCameraPublication = appManagedCallID != nil
        var issue = ""
        do {
            if enabled && AVCaptureDevice.authorizationStatus(for: .video) != .authorized { issue = "denied" }
            else if let update = NuwaxVoipClientPolicy.cameraPublicationUpdate(enabled: enabled,
                foreground: UIApplication.shared.applicationState == .active, keepWhenBackgrounded: keepCameraPublication),
                let target {
                try await updateCameraPublication(update, in: target)
            }
        } catch { issue = captureIssue(.video, error: error) }
        if run != generation || snapshot?["callId"] as? String != id || room !== target ||
            (!keepCameraPublication && UIApplication.shared.applicationState != .active) {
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
            guard enabled, self.appManagedCallID != nil,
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
        guard room != nil, let id = appManagedCallID, snapshot?["callId"] as? String == id,
              snapshot?["mediaType"] as? String == "video" else {
            videoPictureInPicture.stop()
            return
        }
        let source = visibleCallPageID == id ? views.first { !$0.local && $0.view?.window != nil }?.view : nil
        videoPictureInPicture.update(source: source, track: remoteTrack)
    }

    private func releaseMedia() async {
        cameraPublicationTask?.cancel(); cameraPublicationTask = nil
        let old = room; room = nil; switchingCameraTrack = nil; refreshViews()
        connected = false; peerReady = false; await old?.disconnect()
    }
    fileprivate func finish(_ reason: String = "", notifyRemote: Bool = true) {
        trace("call ending reason=\(reason.isEmpty ? "remoteState" : reason)")
        if notifyRemote && !reason.isEmpty && reason != "answeredElsewhere" && reason != "sessionChanged" { closeServerCall(reason) }
        if let id = snapshot?["callId"] as? String {
            history.end(callID: id, reason: reason.isEmpty ? (snapshot?["reason"] as? String ?? "ended") : reason, now: Date().timeIntervalSince1970 * 1000); saveHistory()
            rememberTerminal(id)
            if let system = callSystem { system.end(uuid: uuid(id)) }
            UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: ["voip-\(id)", "voip-permission-\(id)"])
            UNUserNotificationCenter.current().removePendingNotificationRequests(withIdentifiers: ["voip-\(id)", "voip-permission-\(id)"])
        }
        expiryTask?.cancel(); expiryTask = nil
        mediaTask?.cancel(); mediaTask = nil; mediaId = ""
        cameraPublicationTask?.cancel(); cameraPublicationTask = nil
        reconnectTask?.cancel(); reconnectTask = nil; reconnectWindow.cancel()
        cancelRemoteLeft(); everHadRemote = false
        let old = room; room = nil; switchingCameraTrack = nil; refreshViews()
        audioActive = false; systemPaused = false; audioInterrupted = false; defaultAudioRoutePending = false
        let hadCallAudio = ownsCallAudio
        let managesAudioSession = callSystem == nil
        ownsCallAudio = false
        if hadCallAudio { try? AudioManager.shared.setEngineAvailability(.none) }
        let run = generation
        Task {
            await old?.disconnect()
            guard hadCallAudio, !self.ownsCallAudio else { return }
            if managesAudioSession, run == self.generation, self.snapshot == nil, self.room == nil {
                try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
            }
            // LiveKit's audio engine is shared with meetings in this process.
            AudioManager.shared.audioSession.isAutomaticConfigurationEnabled = true
            try? AudioManager.shared.setEngineAvailability(.default)
        }
        if !reason.isEmpty { emit("localEnded", ["reason": reason]) }
        snapshot = nil; appManagedCallID = nil; pendingAppAnswerMedia = nil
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
        clearPendingMeetingAccept(endCall: false)
        meetingPasscodes.removeAll()
        closeServerCall()
        let meetingRevocation = storedPushDevice.flatMap { updateMeetingPushRoute($0, action: "unbind") }
        var activityRevocation: Task<Bool, Never>?
        if #available(iOS 16.1, *) { activityRevocation = (activityTestRoute as? NuwaxCallActivityTestRoute)?.stop() }
        activityTestRoute = nil
        generation += 1; imSocket?.cancel(with: .goingAway, reason: nil); imSocket = nil; stream?.cancel(); stream = nil; finish("sessionChanged")
        let revocation = pushRegistration?.stop(revoke: true); pushRegistration = nil
        getuiBindingTask?.cancel(); getuiBindingTask = nil; getuiBinding = nil
        for work in Array(pushWork.values) { work.cancel() }; pushWork = [:]
        for task in pendingPushExpiry.values { task.cancel() }; pendingPushExpiry = [:]; pendingPushes = [:]
        meetingPushUUIDs.removeAll(); meetingValidatedUUIDs.removeAll(); meetingInvites.removeAll()
        pushRegistry?.desiredPushTypes = []; pushRegistry = nil
        systemBridge?.invalidate()
        systemBridge = nil; configuration = [:]; events = []; terminal = []; terminalOrder = []; callUUIDs = [:]
        audioLifecycle?.stop(); audioLifecycle = nil; history = NuwaxVoipCallHistory(); historyStorage = nil
        UserDefaults.standard.removeObject(forKey: "nuwax-voip-install-session")
        SecItemDelete([kSecClass: kSecClassGenericPassword, kSecAttrService: service] as CFDictionary)
        guard meetingRevocation != nil || activityRevocation != nil else { return revocation }
        return Task {
            let imReleased = await revocation?.value ?? true
            let meetingReleased = await meetingRevocation?.value ?? true
            let activityReleased = await activityRevocation?.value ?? true
            return imReleased && meetingReleased && activityReleased
        }
    }
    private func removePendingPush(_ uuid: UUID) {
        pendingPushes.removeValue(forKey: uuid)
        if meetingInvites[uuid] == nil { pendingPushExpiry.removeValue(forKey: uuid)?.cancel() }
    }
    private func expirePendingPush(_ uuid: UUID, invitation: NuwaxVoipPushInvitation) {
        let run = generation
        pendingPushExpiry[uuid] = Task { @MainActor in
            let wait = max(0, invitation.expiresAt - Date().timeIntervalSince1970 * 1000)
            do { try await Task.sleep(nanoseconds: UInt64(wait * 1_000_000)) } catch { return }
            guard run == self.generation else { return }
            // Meeting invites leave pendingPushes after validation; keep the ringing
            // window alive through meetingInvites and close it with a timeout event.
            if let meeting = self.meetingInvites[uuid] {
                let verified = self.meetingValidatedUUIDs.contains(uuid)
                self.rememberTerminal(invitation.systemKey)
                self.clearMeeting(uuid)
                if verified {
                    self.emit("meetingInvite", ["action": "timeout",
                        "inviteId": meeting.inviteId ?? "", "roomName": meeting.roomName ?? "",
                        "convId": meeting.convId ?? "", "msgId": meeting.msgId ?? ""])
                }
                self.systemBridge?.end(uuid: uuid)
                return
            }
            guard self.pendingPushes[uuid] != nil, !self.validatedSystemUUID(uuid) else { return }
            self.rememberTerminal(invitation.systemKey)
            self.removePendingPush(uuid)
            self.systemBridge?.end(uuid: uuid)
        }
    }
    fileprivate func uuid(_ id: String) -> UUID { if let existing = callUUIDs[id] { return existing }; let result = UUID(); callUUIDs[id] = result; if !configuration.isEmpty { persist() }; return result }
    fileprivate func ownsSystemUUID(_ uuid: UUID) -> Bool {
        meetingPushUUIDs.contains(uuid) || validatedSystemUUID(uuid) || (pendingPushes[uuid] != nil && pendingPushes[uuid]?.declined == false)
    }
    fileprivate func validatedSystemUUID(_ uuid: UUID) -> Bool {
        if pendingMeetingAccept?.uuid == uuid { return true }
        // A verified IM message or a server event on the authenticated socket can authorize the handoff.
        if meetingPushUUIDs.contains(uuid) { return meetingValidatedUUIDs.contains(uuid) }
        guard appManagedCallID == nil, let id = snapshot?["callId"] as? String else { return false }; return callUUIDs[id] == uuid
    }
    fileprivate func isMeetingSystemCall(_ uuid: UUID) -> Bool { meetingInvites[uuid] != nil }

    private func clearMeeting(_ uuid: UUID) {
        pendingPushExpiry.removeValue(forKey: uuid)?.cancel()
        meetingPasscodes.removeValue(forKey: uuid)
        meetingPushUUIDs.remove(uuid)
        meetingValidatedUUIDs.remove(uuid)
        meetingInvites.removeValue(forKey: uuid)
    }

    /// 业务页已经进入同一房间时，立即关闭 CallKit 会议来电及其系统铃声。
    private func dismissMeetingInvite(roomName: String) {
        guard !roomName.isEmpty else { return }
        let matches = meetingInvites.compactMap { uuid, invitation in
            invitation.roomName == roomName ? uuid : nil
        }
        for uuid in matches {
            if let invitation = meetingInvites[uuid] { rememberTerminal(invitation.systemKey) }
            clearMeeting(uuid)
            systemBridge?.end(uuid: uuid)
        }
        if pendingMeetingAccept?.invitation.roomName == roomName { clearPendingMeetingAccept(endCall: true) }
        events.removeAll { event in
            event["type"] as? String == "meetingInvite" && event["roomName"] as? String == roomName
        }
    }

    /// Meeting answer/reject never enters the 1:1 call state machine. The JS layer
    /// opens the meeting room or reports `meeting-invite-handled`.
    fileprivate func meetingAccepted(_ uuid: UUID) {
        guard meetingValidatedUUIDs.contains(uuid), let invitation = meetingInvites[uuid] else { return }
        let passcode = meetingPasscodes[uuid] ?? ""
        rememberTerminal(invitation.systemKey)
        clearMeeting(uuid)
        clearPendingMeetingAccept(endCall: true)
        pendingMeetingAccept = (uuid, invitation, passcode)
        postSignalMeetingHandled(invitation)
        trace("meeting answer waiting for app")
        meetingAcceptExpiry = Task { @MainActor [weak self] in
            do { try await Task.sleep(nanoseconds: 60_000_000_000) } catch { return }
            self?.clearPendingMeetingAccept(endCall: true)
        }
    }

    private func clearPendingMeetingAccept(endCall: Bool) {
        let uuid = pendingMeetingAccept?.uuid
        pendingMeetingAccept = nil
        meetingAcceptExpiry?.cancel()
        meetingAcceptExpiry = nil
        if endCall, let uuid { systemBridge?.end(uuid: uuid) }
    }

    /// Let the system finish unlocking into the App before removing its call UI.
    private func takePendingMeetingAccept(scope: String) -> [String: Any]? {
        guard UIApplication.shared.applicationState == .active, UIApplication.shared.isProtectedDataAvailable,
              !scope.isEmpty, scope == configuration["scope"] as? String,
              let pending = pendingMeetingAccept else { return nil }
        let invitation = pending.invitation
        clearPendingMeetingAccept(endCall: true)
        trace("meeting answer delivered to app")
        return ["type": "meetingInvite", "scope": scope, "action": "accept", "callId": invitation.callId,
                "inviteId": invitation.inviteId ?? "", "roomName": invitation.roomName ?? "",
                "title": invitation.title ?? "", "mediaType": invitation.mediaType, "passcode": pending.passcode,
                "convId": invitation.convId ?? "", "msgId": invitation.msgId ?? ""]
    }

    fileprivate func endSystemCall(_ uuid: UUID) {
        if pendingMeetingAccept?.uuid == uuid {
            clearPendingMeetingAccept(endCall: false)
            return
        }
        if let invitation = meetingInvites[uuid] {
            if !meetingValidatedUUIDs.contains(uuid), var pending = pendingPushes[uuid] {
                // The system can dismiss the UI before the authenticated lookup finishes.
                pending.declined = true
                pendingPushes[uuid] = pending
                systemBridge?.end(uuid: uuid)
            } else {
                rejectVerifiedMeeting(invitation, uuid: uuid)
            }
            return
        }
        if var pending = pendingPushes[uuid], !validatedSystemUUID(uuid) {
            pending.declined = true; pendingPushes[uuid] = pending; rememberTerminal(pending.invitation.callId)
            systemBridge?.end(uuid: uuid)
            return // Send decline only after the authenticated invitation has been verified.
        }
        guard validatedSystemUUID(uuid), let call = snapshot else { return }
        trace("system requested call end")
        finish(NuwaxVoipCallPolicy.endReason(action: "end", state: wireString(call["state"]), callee: call["calleeId"] as? String == configuration["userId"] as? String))
    }

    private func rejectVerifiedMeeting(_ invitation: NuwaxVoipPushInvitation, uuid: UUID) {
        rememberTerminal(invitation.systemKey)
        clearMeeting(uuid)
        emit("meetingInvite", ["action": "reject", "inviteId": invitation.inviteId ?? "",
            "roomName": invitation.roomName ?? "", "convId": invitation.convId ?? "", "msgId": invitation.msgId ?? ""])
        postSignalMeetingHandled(invitation)
        systemBridge?.end(uuid: uuid)
    }

    private func postSignalMeetingHandled(_ invitation: NuwaxVoipPushInvitation) {
        // A cold-start system action may have no UTS listener yet.
        guard invitation.msgId == nil, let inviteId = invitation.inviteId, let room = invitation.roomName else { return }
        let run = generation
        let background = UIApplication.shared.beginBackgroundTask(withName: "NuwaxMeetingHandled", expirationHandler: nil)
        Task { @MainActor [weak self] in
            defer { if background != .invalid { UIApplication.shared.endBackgroundTask(background) } }
            guard let self, run == self.generation else { return }
            if inviteId.hasPrefix("mc-") {
                for delay in [0, 300, 700] {
                    if delay > 0 { try? await Task.sleep(nanoseconds: UInt64(delay) * 1_000_000) }
                    guard run == self.generation else { return }
                    if (try? await self.meetingCloudRequest(["meetingAction": "handled", "inviteId": inviteId], config: self.configuration)) != nil { return }
                }
            }
            _ = try? await self.request("/api/instant-message/calls/meeting-invite-handled",
                                        body: ["inviteId": inviteId, "roomName": room], absolute: true)
        }
    }
    fileprivate func systemReset() {
        clearPendingMeetingAccept(endCall: false)
        meetingPasscodes.removeAll()
        for pending in pendingPushes.values { rememberTerminal(pending.invitation.systemKey) }
        for task in pendingPushExpiry.values { task.cancel() }; pendingPushExpiry = [:]; pendingPushes = [:]
        meetingPushUUIDs.removeAll(); meetingValidatedUUIDs.removeAll(); meetingInvites.removeAll()
        if appManagedCallID == nil { finish("systemReset") }
    }
    fileprivate func ownsSystemManager(_ manager: AnyObject) -> Bool {
        guard let current = systemBridge else { return false }
        return current === manager
    }
    fileprivate func prepareSystemAudio() -> Bool {
        // Set the category before fulfilling the system action. Starting audio remains
        // the system's responsibility and the media engine waits for didActivate.
        do {
            try configureCallAudioSession()
            acquireCallAudio()
            trace("system audio session configured")
            return true
        } catch {
            let failure = error as NSError
            trace("system audio configuration failed domain=\(failure.domain) code=\(failure.code)")
            emit("error", ["code": "CALL_AUDIO_ROUTE_UNAVAILABLE"])
            return false
        }
    }
    private func configureCallAudioSession() throws {
        try AVAudioSession.sharedInstance().setCategory(.playAndRecord, mode: .voiceChat, options: [.allowBluetooth])
    }
    fileprivate func audioActivated(_ active: Bool) {
        guard ownsCallAudio, callSystem != nil else { return }
        let id = snapshot?["callId"] as? String ?? ""
        let outgoing = snapshot?["callerId"] as? String == configuration["userId"] as? String
            && snapshot?["callerDeviceId"] as? String == configuration["deviceId"] as? String
        if active && !NuwaxVoipCallPolicy.mayActivateAudio(state: snapshot?["state"] as? String, outgoing: outgoing, terminal: id.isEmpty || terminal.contains(id)) {
            audioActive = false; updateAudioEngine(); return
        }
        audioActive = active
        trace(active ? "system call audio activated" : "system call audio deactivated")
        if active {
            // A competing audio session can change the category while the call's audio is paused.
            restoreCallAudioCategoryIfNeeded()
            audioInterrupted = false
        }
        updateAudioEngine(); emitAudioRoutes()
    }
    private func restoreCallAudioCategoryIfNeeded() {
        let session = AVAudioSession.sharedInstance()
        guard session.category != .playAndRecord || session.mode != .voiceChat else { return }
        do { try configureCallAudioSession() }
        catch { trace("system call audio category restore failed code=\((error as NSError).code)") }
    }
    fileprivate func incomingAnswerMediaType(_ requested: String?) -> String {
        NuwaxVoipCallPolicy.answerMediaType(invited: snapshot?["mediaType"] as? String, requested: requested)
    }
    fileprivate func permissionPlan(_ media: String) -> NuwaxVoipPermissionPlan {
        func status(_ type: AVMediaType) -> NuwaxVoipPermission {
            switch AVCaptureDevice.authorizationStatus(for: type) {
            case .authorized: return .authorized
            case .notDetermined: return .notDetermined
            default: return .denied
            }
        }
        let camera = status(.video)
        return NuwaxVoipClientPolicy.permissionPlan(microphone: status(.audio), camera: camera,
            video: media == "video" && camera != .denied, foreground: UIApplication.shared.applicationState == .active)
    }
    fileprivate func mediaControlFailed() { emit("error", ["code": "CALL_MEDIA_FAILED"]) }
    fileprivate func permissionPending(mediaType: String) {
        guard let id = snapshot?["callId"] as? String else { return }
        emit("permissionPending")
        if UIApplication.shared.applicationState == .active { emit("openPage"); return }
        let content = UNMutableNotificationContent()
        let labels = configuration["labels"] as? [String: String] ?? [:]
        content.title = configuration["callLabel"] as? String ?? "Nuwax"
        if mediaType == "video" {
            content.body = labels["permissionRequired"] ?? "Open Nuwax to grant microphone and camera access and answer."
        } else {
            content.body = labels["permissionForeground"] ?? "Open Nuwax to grant microphone access and answer."
        }
        // Default notification action opens the App. UniPush retains delegate ownership.
        UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: "voip-permission-\(id)", content: content, trigger: nil))
    }
    fileprivate func permissionFailed() {
        emit("error", ["code": "CALL_PERMISSION_REQUIRED"]); emit("openPage"); finish("permissionDenied")
    }
    private func becameActive() {
        if #available(iOS 16.1, *) { (activityTestRoute as? NuwaxCallActivityTestRoute)?.refresh() }
        refreshGetuiPushRoute()
        if !activityTestEnabled, let device = storedPushDevice, requiredPushRegistration == device.registrationId {
            updateMeetingPushRoute(device, action: "bind")
        }
        systemBridge?.resumePendingAnswer()
        guard snapshot != nil else { return }
        videoPictureInPicture.returnedToForeground()
        emitAudioRoutes()
        refreshCallAfterVisibilityChange()
    }
    private func switchRingingCallToSystem() -> [String: Any]? {
        guard let id = appManagedCallID, var call = snapshot,
              call["callId"] as? String == id, call["state"] as? String == "ringing",
              call["calleeId"] as? String == configuration["userId"] as? String,
              (call["expiresAt"] as? Double ?? 0) > Date().timeIntervalSince1970 * 1000 else { return nil }
        appManagedCallID = nil
        // The UI has already seen the app-owned snapshot, so the system update needs a new version.
        call["version"] = (call["version"] as? Int ?? 0) + 1
        snapshot = call
        trace("ringing app call handed to system")
        return call
    }
    private func enteredBackground() {
        if UIApplication.shared.applicationState == .background, let system = systemBridge,
           let call = switchRingingCallToSystem(), let id = call["callId"] as? String {
            system.register(call, uuid: uuid(id), incoming: true)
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
                foreground: UIApplication.shared.applicationState == .active, keepWhenBackgrounded: self.appManagedCallID != nil) {
                if update { await self.setCamera(true) }
                else { try? await self.updateCameraPublication(false, in: target) }
            }
            if self.room === target { self.refreshViews() }
        }
    }
    private func refreshGetuiPushRoute() {
        if #available(iOS 16.1, *) { (activityTestRoute as? NuwaxCallActivityTestRoute)?.refresh() }
        if pushProvider == "unipush", let registry = pushRegistry,
           let token = registry.pushToken(for: .voIP) { updatePushToken(token, registry: registry) }
    }
    fileprivate func pauseAudio(_ paused: Bool) {
        guard callSystem != nil else { return }
        systemPaused = paused
        updateAudioEngine()
    }
    private func handleInterruption(began: Bool, resume: Bool, reason: UInt?) {
        guard ownsCallAudio, snapshot != nil else { return }
        trace("call audio interruption began=\(began) resume=\(resume) reason=\(reason.map(String.init) ?? "unknown")")
        if began {
            audioInterrupted = true
        } else if resume {
            if callSystem != nil {
                // CallKit and LiveCommunicationKit each own activation of their audio session.
                if audioActive { restoreCallAudioCategoryIfNeeded(); audioInterrupted = false }
            } else {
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
            terminal: id.isEmpty || terminal.contains(id), active: audioActive, paused: systemPaused, interrupted: audioInterrupted)
        let availability = AudioEngineAvailability(isInputAvailable: enabled && mediaIssues["localMicIssue"] == nil,
                                                  isOutputAvailable: enabled)
        do { try AudioManager.shared.setEngineAvailability(availability) }
        catch {
            trace("call audio engine transition failed enabled=\(enabled) code=\((error as NSError).code)")
            emit("error", ["code": "CALL_AUDIO_ROUTE_UNAVAILABLE"])
        }
        if reportState { emit("audioInterrupted", ["enabled": systemPaused || audioInterrupted || !audioActive]) }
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
        audioRouteChosen = true
        let session = AVAudioSession.sharedInstance()
        do {
            if route == "speaker" || route == "earpiece" {
                AudioManager.shared.isSpeakerOutputPreferred = route == "speaker"
                try session.setPreferredInput(session.availableInputs?.first { $0.portType == .builtInMic })
                try session.overrideOutputAudioPort(route == "speaker" ? .speaker : .none)
            } else {
                guard let input = session.availableInputs?.first(where: { $0.uid == route || (route == "bluetooth" && $0.portType == .bluetoothHFP) }) else { throw VoipError.invalid }
                AudioManager.shared.isSpeakerOutputPreferred = false
                try session.overrideOutputAudioPort(.none); try session.setPreferredInput(input)
            }
            emitAudioRoutes()
        } catch { emit("error", ["code": "CALL_AUDIO_ROUTE_UNAVAILABLE"]); emitAudioRoutes() }
    }
    private func updateProximity(pageForeground: Bool = true) {
        let phase = snapshot?["state"] as? String
        let id = snapshot?["callId"] as? String
        let shouldMonitor = pageForeground && UIApplication.shared.applicationState == .active &&
            id != nil && visibleCallPageID == id && (phase == "connecting" || phase == "active") &&
            snapshot?["mediaType"] as? String == "audio" && audioActive && !systemPaused && !audioInterrupted &&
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
        var stored = configuration; stored["systemUUIDs"] = callUUIDs.mapValues { $0.uuidString }
        stored["terminalCallIds"] = terminalOrder
        guard let data = try? JSONSerialization.data(withJSONObject: stored) else { return }
        if !NuwaxVoipSessionStorage.write(data, service: service) { emit("error", ["code": "CALL_SECURE_STORAGE_FAILED"]) }
    }
    private func rememberTerminal(_ id: String) {
        let previous = terminal
        terminalOrder = NuwaxVoipCallPolicy.terminalHistory(terminalOrder + [id]); terminal = Set(terminalOrder)
        for removed in previous.subtracting(terminal) { callUUIDs.removeValue(forKey: removed) }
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
            guard self.room === room, let id = self.snapshot?["callId"] as? String,
                  !self.business || self.isCallPeer(participant.identity?.stringValue),
                  NuwaxVoipCallPolicy.isPeerReady(data, topic: topic, callID: id) else { return }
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
            if publication.track is AudioTrack && (!self.business || self.isCallPeer(participant.identity?.stringValue)) { self.markPeerReady() } }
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
extension NuwaxVoipBridge: @preconcurrency PKPushRegistryDelegate {
    private func updatePushToken(_ data: Data, registry: PKPushRegistry) {
        guard registry === pushRegistry, !configuration.isEmpty else { return }
        getuiBindingTask?.cancel(); getuiBindingTask = nil
        if data.isEmpty {
            if let device = storedPushDevice { updateMeetingPushRoute(device, action: "unbind") }
            getuiBinding = nil
            pushRegistration?.stop(revoke: true)
            configuration.removeValue(forKey: "apnsRegistration")
            configuration.removeValue(forKey: "pushRoutePaused")
            configuration.removeValue(forKey: "pushRouteRevoked")
            persist(); return
        }
        if pushProvider == "unipush" {
            if let previous = storedPushDevice, !previous.hasToken(data) { pausePushRoute() }
            let run = generation
            getuiBindingTask = Task { @MainActor [weak self] in
                guard let self else { return }
                defer { if !Task.isCancelled { self.getuiBindingTask = nil } }
                for attempt in 0..<5 {
                    if attempt > 0 {
                        do { try await Task.sleep(nanoseconds: UInt64(attempt) * 1_000_000_000) } catch { return }
                    }
                    guard !Task.isCancelled, run == self.generation, registry === self.pushRegistry else { return }
                    guard let cid = NuwaxVoipGetui.clientId(), NuwaxVoipApnsDevice.validCid(cid) else { continue }
                    if let previous = self.storedPushDevice, previous.cid != cid { self.pausePushRoute() }
                    if self.getuiBinding?.token != data || self.getuiBinding?.cid != cid {
                        guard NuwaxVoipGetui.bind(data) else { continue }
                        self.getuiBinding = (data, cid)
                        self.trace("Getui accepted PushKit token argument")
                    }
                    self.registerPushDevice(data, cid: cid)
                    return
                }
                if self.configuration["pushRoutePaused"] as? Bool == true {
                    self.pushRegistration?.stop(revoke: true)
                    self.configuration["pushRouteRevoked"] = true
                    self.persist()
                }
                self.emit("pushRegistration", ["provider": "unipush", "state": "unavailable", "nativePush": false])
            }
            return
        }
        registerPushDevice(data, cid: nil)
    }

    private var storedPushDevice: NuwaxVoipApnsDevice? {
        (configuration["apnsRegistration"] as? [String: Any]).flatMap { NuwaxVoipApnsDevice(stored: $0) }
    }

    private var requiredPushRegistration: String? {
        guard pushProvider == "unipush" else { return nil }
        if configuration["pushRoutePaused"] as? Bool == true { return "" }
        return storedPushDevice?.registrationId ?? ""
    }

    private func pausePushRoute() {
        guard configuration["pushRoutePaused"] as? Bool != true else { return }
        if let device = storedPushDevice { updateMeetingPushRoute(device, action: "unbind") }
        pushRegistration?.stop(revoke: false)
        configuration["pushRoutePaused"] = true
        persist()
    }

    private func registerPushDevice(_ data: Data, cid: String?) {
        let config = configuration
        // The signed host owns APNs environment. Never infer it from DEBUG or the API domain.
        let profileURL = Bundle.main.url(forResource: "embedded", withExtension: "mobileprovision")
        let profile = profileURL.flatMap { try? Data(contentsOf: $0) }
        let environment = profileURL != nil && profile == nil ? "" :
            (NuwaxVoipClientPolicy.pushEnvironment(profile: profile,
                explicit: Bundle.main.object(forInfoDictionaryKey: "NuwaxVoipAPNSEnvironment") as? String) ?? "")
        let bundle = Bundle.main.bundleIdentifier ?? "", device = config["deviceId"] as? String ?? ""
        guard let candidate = NuwaxVoipApnsDevice(token: data, bundleId: bundle, environment: environment,
                                                 deviceId: device, cid: cid), candidate.provider == pushProvider else {
            emit("pushRegistration", ["provider": pushProvider, "state": "configurationMissing", "nativePush": false]); return
        }
        let registration = candidate.replacing(storedPushDevice, forceNew: configuration["pushRouteRevoked"] as? Bool == true)
        configuration["apnsRegistration"] = registration.stored
        configuration.removeValue(forKey: "pushRoutePaused")
        configuration.removeValue(forKey: "pushRouteRevoked")
        persist()
        pushRegistration?.register(registration)
    }
    public func pushRegistry(_ registry: PKPushRegistry, didUpdate pushCredentials: PKPushCredentials, for type: PKPushType) {
        guard type == .voIP else { return }
        updatePushToken(pushCredentials.token, registry: registry)
    }
    public func pushRegistry(_ registry: PKPushRegistry, didInvalidatePushTokenFor type: PKPushType) {
        guard type == .voIP else { return }
        updatePushToken(Data(), registry: registry)
    }
    public func pushRegistry(_ registry: PKPushRegistry, didReceiveIncomingPushWith payload: PKPushPayload,
                             for type: PKPushType, completion: @escaping @Sendable () -> Void) {
        guard type == .voIP else { completion(); return }
        // The registry delivers on .main. CallKit on older iOS requires the
        // report to start on this callback's run loop, before a Swift task hop.
        receiveVoipPush(payload, mustReport: true, completion: completion)
    }
    #if compiler(>=6.3)
    @available(iOS 26.4, *)
    public func pushRegistry(_ registry: PKPushRegistry, didReceiveIncomingVoIPPushWith payload: PKPushPayload, metadata: PKVoIPPushMetadata) async {
        await withCheckedContinuation { continuation in
            receiveVoipPush(payload, mustReport: metadata.mustReport) { continuation.resume() }
        }
    }
    #endif
    private func receiveVoipPush(_ payload: PKPushPayload, mustReport: Bool, completion: @escaping @Sendable () -> Void) {
        restore()
        let run = generation
        let route = requiredPushRegistration
        let invitation = NuwaxVoipPushInvitation(payload.dictionaryPayload, userId: configuration["userId"] as? String ?? "",
            business: business, now: Date().timeIntervalSince1970 * 1000, requiredRegistrationId: route,
            pushBusinessEnvironment: configuration["pushBusinessEnvironment"] as? String)
        // Foreground invitations use the existing IM banner. Older PushKit callbacks
        // still require a system report if a VoIP push reaches an active app.
        if !mustReport, invitation?.scene == "meeting", UIApplication.shared.applicationState == .active {
            refreshForegroundMeetingFromPush(invitation, run: run, route: route)
            trace("PushKit meeting report skipped in foreground")
            completion()
            return
        }
        if !mustReport, let invitation, invitation.scene == "call", business, UIApplication.shared.applicationState == .active {
            if invitation.callId != appManagedCallID { refreshForegroundCallFromPush(invitation, run: run, route: route) }
            if pushProvider == "unipush" {
                let raw = payload.dictionaryPayload
                Task { @MainActor in NuwaxVoipGetui.recordReceipt(raw) }
            }
            completion()
            return
        }
        let trackedInvitation: NuwaxVoipPushInvitation?
        let promotedRingingCall: Bool
        if let invitation, invitation.scene == "call", invitation.callId == appManagedCallID {
            // A ringing call can still be presented by the system. Once App audio has
            // been accepted, report any mandatory duplicate under a separate UUID.
            promotedRingingCall = invitation.convId == snapshot?["convId"] as? String &&
                invitation.msgId == snapshot?["msgId"] as? String &&
                invitation.mediaType == snapshot?["mediaType"] as? String &&
                switchRingingCallToSystem() != nil
            trackedInvitation = promotedRingingCall ? invitation : nil
        } else {
            promotedRingingCall = false
            trackedInvitation = invitation
        }
        if trackedInvitation == nil && !mustReport {
            trace("PushKit skipped optional untracked invitation")
            completion()
            return
        }
        let systemUUID = trackedInvitation.map { uuid($0.systemKey) } ?? UUID()
        trace("PushKit received callId=\(trackedInvitation?.callId ?? "untracked") systemUUID=\(systemUUID.uuidString)")
        let system: NuwaxSystemCalling
        if let current = systemBridge { system = current }
        else if #available(iOS 17.4, *) { system = NuwaxSystemCalls(owner: self); systemBridge = system }
        else { system = NuwaxLegacySystemCalls(owner: self); systemBridge = system }
        let duplicate = pendingPushes[systemUUID] != nil
        if let invitation = trackedInvitation, !terminal.contains(invitation.systemKey), !duplicate, !validatedSystemUUID(systemUUID) {
            pendingPushes[systemUUID] = PendingPush(invitation: invitation)
            expirePendingPush(systemUUID, invitation: invitation)
        }
        // Mark the meeting UUID before report so an early answer still routes to the
        // meeting flow instead of the 1:1 call state machine.
        if let invitation = trackedInvitation, invitation.scene == "meeting", snapshot == nil, meetingInvites[systemUUID] == nil,
           !terminal.contains(invitation.systemKey) {
            meetingPushUUIDs.insert(systemUUID)
            meetingInvites[systemUUID] = invitation
        }
        let workID = UUID()
        var backgroundID = UIBackgroundTaskIdentifier.invalid
        let work = NuwaxVoipPushWork(finished: { [weak self] in
            if backgroundID != .invalid {
                UIApplication.shared.endBackgroundTask(backgroundID); backgroundID = .invalid
            }
            self?.pushWork.removeValue(forKey: workID)
        })
        pushWork[workID] = work
        backgroundID = UIApplication.shared.beginBackgroundTask(withName: "NuwaxVoipInvitation") { [weak self, weak work] in
            Task { @MainActor in
                work?.cancel()
                guard let self, run == self.generation, !self.validatedSystemUUID(systemUUID) else { return }
                self.trace("PushKit validation background time expired systemUUID=\(systemUUID.uuidString)")
                if let invitation = trackedInvitation {
                    self.rememberTerminal(invitation.systemKey)
                    if invitation.scene == "meeting" { self.clearMeeting(systemUUID) }
                }
                self.removePendingPush(systemUUID); system.end(uuid: systemUUID)
            }
        }
        let report = invitation?.report(labels: configuration["labels"] as? [String: Any] ?? [:])
            ?? ["displayName": "Nuwax", "mediaType": "audio"]
        work.reportThenValidate(report: { finished in
            system.reportIncoming(report, uuid: systemUUID, requiredByPushKit: mustReport, completion: finished)
        }, validate: { [weak self] in
            guard let self, run == self.generation, let invitation = trackedInvitation, !self.configuration.isEmpty else { system.end(uuid: systemUUID); return }
            await self.validatePush(invitation, systemUUID: systemUUID, system: system, run: run, duplicate: duplicate, route: route)
        }, completion: { [weak self] result in
            defer { completion() }
            guard let self else { return }
            switch result {
            case .success:
                self.trace("PushKit report completed systemUUID=\(systemUUID.uuidString)")
                if self.pushProvider == "unipush", invitation != nil {
                    let raw = payload.dictionaryPayload
                    Task { @MainActor in NuwaxVoipGetui.recordReceipt(raw) }
                }
            case .failure(let error):
                system.end(uuid: systemUUID)
                if run == self.generation {
                    if trackedInvitation?.scene == "meeting" { self.clearMeeting(systemUUID) }
                    self.removePendingPush(systemUUID)
                    if promotedRingingCall, self.validatedSystemUUID(systemUUID) {
                        self.systemIncomingFailed(systemUUID, error: error)
                        return
                    }
                    if let invitation = trackedInvitation {
                        self.rememberTerminal(invitation.systemKey)
                        if self.snapshot == nil { self.emit("error", ["code": NuwaxVoipIncomingFailure(error).code]) }
                    }
                }
            }
        })
    }

    private func refreshForegroundCallFromPush(_ invitation: NuwaxVoipPushInvitation, run: Int, route: String?) {
        guard let conv = invitation.convId, let msg = invitation.msgId else { return }
        Task { @MainActor [weak self] in
            guard let self, run == self.generation, route == self.requiredPushRegistration,
                  !self.terminal.contains(invitation.callId),
                  let message = try? await self.request("/api/instant-message/messages/\(msg)?convId=\(conv)", absolute: true),
                  run == self.generation, route == self.requiredPushRegistration,
                  invitation.matches(message, now: Date().timeIntervalSince1970 * 1000),
                  var call = await self.businessInvitation(message, senderAvatar: invitation.senderAvatar),
                  run == self.generation, route == self.requiredPushRegistration,
                  invitation.expiresAt > Date().timeIntervalSince1970 * 1000 else { return }
            call["expiresAt"] = invitation.expiresAt
            self.adoptBusinessInvitation(call)
        }
    }

    private func refreshForegroundMeetingFromPush(_ invitation: NuwaxVoipPushInvitation?, run: Int, route: String?) {
        guard let invitation, invitation.isSignalPush, !terminal.contains(invitation.systemKey) else { return }
        Task { @MainActor [weak self] in
            guard let self, let (verified, signal) = try? await self.lookupSignalMeeting(invitation),
                  run == self.generation, route == self.requiredPushRegistration,
                  !self.terminal.contains(invitation.systemKey) else { return }
            if UIApplication.shared.applicationState == .background {
                self.presentBackgroundMeeting(verified, passcode: signal["passcode"] as? String ?? "")
            } else {
                self.emit("meetingInviteSignal", ["event": ["eventType": "meeting:invite", "payload": signal]])
            }
        }
    }

    private func lookupSignalMeeting(_ invitation: NuwaxVoipPushInvitation) async throws -> (NuwaxVoipPushInvitation, [String: Any]) {
        guard let id = invitation.inviteId else { throw VoipError.invalid }
        let signal = try await meetingCloudRequest(["meetingAction": "lookup", "inviteId": id], config: configuration)
        guard let verified = invitation.verifiedMeetingSignal(signal, now: Date().timeIntervalSince1970 * 1000) else {
            throw VoipError.invalid
        }
        return (verified, signal)
    }

    private func validatePush(_ invitation: NuwaxVoipPushInvitation, systemUUID: UUID, system: NuwaxSystemCalling, run: Int, duplicate: Bool, route: String?) async {
        // The online path may have independently validated this same call while
        // HTTP was pending. Cancelling redundant push work must not end it.
        let endIfUnverified = {
            if run != self.generation || !self.validatedSystemUUID(systemUUID) { system.end(uuid: systemUUID) }
        }
        guard !Task.isCancelled, run == generation, route == requiredPushRegistration else { endIfUnverified(); return }
        if duplicate && pendingPushes[systemUUID]?.declined == true { system.end(uuid: systemUUID); return }
        if validatedSystemUUID(systemUUID) {
            if let current = snapshot,
               let updated = invitation.backfillCallerAvatar(current, now: Date().timeIntervalSince1970 * 1000) {
                snapshot = updated
                emitSnapshot(updated)
            }
            if !duplicate { removePendingPush(systemUUID) }
            return
        }
        if duplicate { return }
        guard pendingPushes[systemUUID] != nil, !terminal.contains(invitation.systemKey) || pendingPushes[systemUUID]?.declined == true else { removePendingPush(systemUUID); endIfUnverified(); return }
        defer { if run == generation { removePendingPush(systemUUID) } }
        if invitation.scene == "meeting" {
            // Busy: keep the chat card only, never interrupt an active call.
            guard snapshot == nil else { system.end(uuid: systemUUID); return }
            do {
                let verified: NuwaxVoipPushInvitation
                let fields: [String: Any]
                if invitation.isSignalPush {
                    (verified, fields) = try await lookupSignalMeeting(invitation)
                } else {
                    guard let conv = invitation.convId, let msg = invitation.msgId else { throw VoipError.invalid }
                    let message = try await request("/api/instant-message/messages/\(msg)?convId=\(conv)", absolute: true)
                    guard invitation.matches(message, now: Date().timeIntervalSince1970 * 1000) else { throw VoipError.invalid }
                    verified = invitation
                    fields = message["body"] as? [String: Any] ?? [:]
                }
                guard !Task.isCancelled, run == generation, route == requiredPushRegistration,
                      !terminal.contains(invitation.systemKey), meetingInvites[systemUUID] != nil,
                      let pending = pendingPushes[systemUUID], snapshot == nil else { throw VoipError.invalid }
                if pending.declined {
                    rejectVerifiedMeeting(verified, uuid: systemUUID)
                    return
                }
                meetingInvites[systemUUID] = verified
                meetingValidatedUUIDs.insert(systemUUID)
                meetingPasscodes[systemUUID] = fields["passcode"] as? String ?? ""
                system.invitationReady(uuid: systemUUID)
                if invitation.isSignalPush, meetingInvites[systemUUID] != nil {
                    if UIApplication.shared.applicationState == .active {
                        // Older PushKit delegates require a report even in the foreground.
                        // Once verified, return presentation to the app if the user hasn't answered it.
                        clearMeeting(systemUUID)
                        system.end(uuid: systemUUID)
                        emit("meetingInviteSignal", ["event": ["eventType": "meeting:invite", "payload": fields]])
                    } else if let name = verified.report(labels: configuration["labels"] as? [String: Any] ?? [:])["displayName"] as? String {
                        system.updateIncomingCallerName(name, uuid: systemUUID)
                    }
                }
            } catch {
                if run == generation, !validatedSystemUUID(systemUUID) { clearMeeting(systemUUID) }
                endIfUnverified()
            }
            return
        }
        do {
            if business, let conv = invitation.convId, let msg = invitation.msgId {
                let message = try await request("/api/instant-message/messages/\(msg)?convId=\(conv)", absolute: true)
                guard !Task.isCancelled, run == generation, route == requiredPushRegistration,
                      invitation.matches(message, now: Date().timeIntervalSince1970 * 1000),
                      var next = await businessInvitation(message, senderAvatar: invitation.senderAvatar), run == generation,
                      !Task.isCancelled, route == requiredPushRegistration, let pending = pendingPushes[systemUUID] else { endIfUnverified(); return }
                next["expiresAt"] = invitation.expiresAt
                if pending.declined { notifyBusinessEnd(next, reason: "rejected"); system.end(uuid: systemUUID); return }
                guard !terminal.contains(invitation.callId) else { system.end(uuid: systemUUID); return }
                adoptBusinessInvitation(next)
            } else {
                let value = try await request("/\(invitation.callId)")
                guard !Task.isCancelled, run == generation, let pending = pendingPushes[systemUUID] else { endIfUnverified(); return }
                if pending.declined {
                    _ = try? await request("/\(invitation.callId)/actions", body: ["action": "reject", "actionId": UUID().uuidString])
                    system.end(uuid: systemUUID); return
                }
                adopt(value)
            }
            if validatedSystemUUID(systemUUID) {
                trace("PushKit invitation verified callId=\(invitation.callId) systemUUID=\(systemUUID.uuidString)")
                system.invitationReady(uuid: systemUUID)
            }
            else { system.end(uuid: systemUUID) }
        } catch {
            endIfUnverified()
            if run == generation, !validatedSystemUUID(systemUUID) { emit("error", ["code": "CALL_INVITATION_FAILED"]) }
        }
    }
}
private final class WeakVideoView {
    weak var view: VideoView?; let local: Bool
    init(_ view: VideoView, local: Bool) { self.view = view; self.local = local }
}
private enum VoipError: Error { case invalid }

@MainActor private protocol NuwaxSystemCalling: AnyObject {
    func reportIncoming(_ payload: [AnyHashable: Any], uuid: UUID, requiredByPushKit: Bool,
                        completion: @escaping NuwaxVoipPushWork.ReportCompletion)
    func register(_ snapshot: [String: Any], uuid: UUID, incoming: Bool)
    func updateIncomingCallerName(_ name: String, uuid: UUID)
    func isPresented(uuid: UUID) -> Bool
    func requestAnswer(uuid: UUID, mediaType: String)
    func requestMute(uuid: UUID, muted: Bool)
    func mediaConnected(uuid: UUID)
    func peerMediaReady(uuid: UUID)
    func end(uuid: UUID)
    func invalidate()
    func invitationReady(uuid: UUID)
    func resumePendingAnswer()
}

/** iOS 15–17.3 使用 CallKit；17.4+ 由下方 LiveCommunicationKit 实现接管。 */
@MainActor private final class NuwaxLegacySystemCalls: NSObject, NuwaxSystemCalling, @preconcurrency CXProviderDelegate {
    private weak var owner: NuwaxVoipBridge?
    private let provider: CXProvider
    private let controller = CXCallController()
    private var registry = NuwaxVoipSystemCallRegistry()
    private var answers: [UUID: CXAnswerCallAction] = [:]
    private var answerModes: [UUID: String] = [:]
    private var permissionRequests = Set<UUID>()
    private var permissionWaiting = Set<UUID>()

    init(owner: NuwaxVoipBridge) {
        self.owner = owner
        let configuration = CXProviderConfiguration(localizedName: "Nuwax")
        configuration.maximumCallGroups = 1
        configuration.maximumCallsPerCallGroup = 1
        configuration.supportsVideo = true
        configuration.supportedHandleTypes = [.generic]
        configuration.includesCallsInRecents = false
        configuration.ringtoneSound = "nuwax_voip_ring.wav"
        provider = CXProvider(configuration: configuration)
        super.init()
        provider.setDelegate(self, queue: nil)
    }

    func reportIncoming(_ payload: [AnyHashable: Any], uuid: UUID, requiredByPushKit: Bool,
                        completion: @escaping NuwaxVoipPushWork.ReportCompletion) {
        if !requiredByPushKit && registry.isReported(uuid) {
            if registry.hasEnded(uuid) { end(uuid: uuid) }
            else { owner?.systemIncomingReady(uuid) }
            completion(.success(()))
            return
        }
        guard let run = registry.beginIncomingReport(uuid, requiredByPushKit: requiredByPushKit) else {
            completion(.success(()))
            return
        }
        let update = CXCallUpdate()
        let name = NuwaxVoipPushInvitation.systemCallerName(payload) ?? "Nuwax"
        update.remoteHandle = CXHandle(type: .generic, value: payload["handle"] as? String ?? name)
        update.localizedCallerName = name
        update.hasVideo = payload["mediaType"] as? String == "video"
        provider.reportNewIncomingCall(with: uuid, update: update) { error in
            Task { @MainActor in
                if let error, !self.isDuplicateReport(error, uuid: uuid, requiredByPushKit: requiredByPushKit) {
                    self.registry.registrationFailed(uuid, generation: run)
                    completion(.failure(error))
                    return
                }
                guard run == self.registry.generation, self.owner?.ownsSystemManager(self) == true else {
                    self.provider.reportCall(with: uuid, endedAt: Date(), reason: .remoteEnded)
                    completion(.success(()))
                    return
                }
                self.registry.registrationReported(uuid, generation: run)
                if self.registry.hasEnded(uuid) { self.end(uuid: uuid) }
                else { self.owner?.systemIncomingReady(uuid) }
                completion(.success(()))
            }
        }
    }

    private func isDuplicateReport(_ error: Error, uuid: UUID, requiredByPushKit: Bool) -> Bool {
        requiredByPushKit && NuwaxVoipCallPolicy.isDuplicateIncomingReport(error) &&
            (registry.isReported(uuid) || controller.callObserver.calls.contains { $0.uuid == uuid && !$0.hasEnded })
    }

    func register(_ snapshot: [String: Any], uuid: UUID, incoming: Bool) {
        if incoming {
            reportIncoming(snapshot, uuid: uuid, requiredByPushKit: false) { [weak self] result in
                if case .failure(let error) = result, self?.owner?.ownsSystemUUID(uuid) == true {
                    self?.owner?.systemIncomingFailed(uuid, error: error)
                }
            }
            return
        }
        guard let run = registry.beginRegistration(uuid) else { return }
        let handle = CXHandle(type: .generic, value: snapshot["calleeId"] as? String ?? uuid.uuidString)
        let action = CXStartCallAction(call: uuid, handle: handle)
        action.isVideo = snapshot["mediaType"] as? String == "video"
        controller.request(CXTransaction(action: action)) { [weak self] error in
            Task { @MainActor in
                guard let self else { return }
                if error == nil, self.registry.registrationIsCurrent(uuid, generation: run) {
                    self.registry.registrationReported(uuid, generation: run)
                } else if self.owner?.ownsSystemUUID(uuid) == true { self.owner?.finish("systemUnavailable") }
            }
        }
    }

    func isPresented(uuid: UUID) -> Bool { registry.isReported(uuid) && !registry.hasEnded(uuid) }

    func updateIncomingCallerName(_ name: String, uuid: UUID) {
        guard isPresented(uuid: uuid) else { return }
        let update = CXCallUpdate()
        update.remoteHandle = CXHandle(type: .generic, value: name)
        update.localizedCallerName = name
        if owner?.isMeetingSystemCall(uuid) == true { update.hasVideo = true }
        provider.reportCall(with: uuid, updated: update)
    }

    func requestAnswer(uuid: UUID, mediaType: String) {
        guard owner?.validatedSystemUUID(uuid) == true, !registry.hasEnded(uuid), answers[uuid] == nil else { return }
        answerModes[uuid] = mediaType
        controller.request(CXTransaction(action: CXAnswerCallAction(call: uuid))) { [weak self] error in
            Task { @MainActor in
                if error != nil, self?.owner?.validatedSystemUUID(uuid) == true { self?.owner?.finish("systemUnavailable") }
            }
        }
    }

    func requestMute(uuid: UUID, muted: Bool) {
        guard owner?.validatedSystemUUID(uuid) == true, isPresented(uuid: uuid) else { return }
        controller.request(CXTransaction(action: CXSetMutedCallAction(call: uuid, muted: muted))) { [weak self] error in
            Task { @MainActor in if error != nil { self?.owner?.mediaControlFailed() } }
        }
    }

    func mediaConnected(uuid: UUID) { provider.reportOutgoingCall(with: uuid, startedConnectingAt: Date()) }
    func peerMediaReady(uuid: UUID) { provider.reportOutgoingCall(with: uuid, connectedAt: Date()) }

    func end(uuid: UUID) {
        registry.markEnded(uuid)
        answers.removeValue(forKey: uuid)?.fail()
        answerModes.removeValue(forKey: uuid)
        permissionRequests.remove(uuid)
        permissionWaiting.remove(uuid)
        guard registry.isReported(uuid) else { return }
        controller.request(CXTransaction(action: CXEndCallAction(call: uuid))) { [weak self] error in
            Task { @MainActor in
                guard let self, error != nil else { return }
                self.provider.reportCall(with: uuid, endedAt: Date(), reason: .remoteEnded)
                self.registry.systemEnded(uuid)
            }
        }
    }

    func invalidate() {
        registry.reset()
        for action in answers.values { action.fail() }
        answers = [:]; answerModes = [:]; permissionRequests = []; permissionWaiting = []
        provider.invalidate()
    }

    func invitationReady(uuid: UUID) {
        guard let owner, owner.ownsSystemManager(self), owner.validatedSystemUUID(uuid),
              answers[uuid] != nil, !registry.hasEnded(uuid), !permissionRequests.contains(uuid) else { return }
        if owner.isMeetingSystemCall(uuid) {
            answers.removeValue(forKey: uuid)?.fulfill()
            answerModes.removeValue(forKey: uuid)
            owner.meetingAccepted(uuid)
            return
        }
        let media = owner.incomingAnswerMediaType(answerModes[uuid])
        switch owner.permissionPlan(media) {
        case .foreground: permissionWaiting.insert(uuid); owner.permissionPending(mediaType: media); return
        case .settings: owner.permissionFailed(); return
        case .request:
            permissionRequests.insert(uuid); permissionWaiting.insert(uuid); owner.permissionPending(mediaType: media)
            NuwaxVoipBridge.requestPermissions(media) { [weak self] granted in
                Task { @MainActor in
                    guard let self else { return }
                    self.permissionRequests.remove(uuid)
                    guard self.owner?.ownsSystemManager(self) == true, self.owner?.validatedSystemUUID(uuid) == true, self.answers[uuid] != nil, !self.registry.hasEnded(uuid) else { return }
                    if granted || self.owner?.permissionPlan(media) == .ready { self.invitationReady(uuid: uuid) }
                    else { self.owner?.permissionFailed() }
                }
            }
            return
        case .ready: break
        }
        permissionWaiting.remove(uuid)
        Task {
            guard owner.validatedSystemUUID(uuid) else { answers.removeValue(forKey: uuid)?.fail(); return }
            guard owner.prepareSystemAudio() else {
                answers.removeValue(forKey: uuid)?.fail()
                owner.finish("systemUnavailable")
                return
            }
            if await owner.action("accept", answerMediaType: media) {
                answers.removeValue(forKey: uuid)?.fulfill()
            } else {
                answers.removeValue(forKey: uuid)?.fail()
                if owner.validatedSystemUUID(uuid) { owner.finish("actionFailed") }
            }
        }
    }

    func resumePendingAnswer() { for uuid in Array(answers.keys) { invitationReady(uuid: uuid) } }

    func provider(_ provider: CXProvider, perform action: CXStartCallAction) {
        guard let owner, owner.ownsSystemManager(self), owner.ownsSystemUUID(action.callUUID), !registry.hasEnded(action.callUUID) else { action.fail(); return }
        guard owner.prepareSystemAudio() else { action.fail(); owner.finish("systemUnavailable"); return }
        action.fulfill(); provider.reportOutgoingCall(with: action.callUUID, startedConnectingAt: Date())
    }
    func provider(_ provider: CXProvider, perform action: CXAnswerCallAction) {
        guard owner?.ownsSystemUUID(action.callUUID) == true, !registry.hasEnded(action.callUUID), answers[action.callUUID] == nil else { action.fail(); return }
        answers[action.callUUID] = action
        invitationReady(uuid: action.callUUID)
    }
    func provider(_ provider: CXProvider, perform action: CXEndCallAction) {
        registry.markEnded(action.callUUID); registry.systemEnded(action.callUUID); action.fulfill()
        if owner?.ownsSystemUUID(action.callUUID) == true { owner?.endSystemCall(action.callUUID) }
    }
    func provider(_ provider: CXProvider, perform action: CXSetMutedCallAction) {
        Task {
            if await owner?.setMicrophone(!action.isMuted) == true { action.fulfill() }
            else { action.fail() }
        }
    }
    func providerDidReset(_ provider: CXProvider) { if owner?.ownsSystemManager(self) == true { owner?.systemReset() } }
    func provider(_ provider: CXProvider, didActivate audioSession: AVAudioSession) { if owner?.ownsSystemManager(self) == true { owner?.audioActivated(true) } }
    func provider(_ provider: CXProvider, didDeactivate audioSession: AVAudioSession) { if owner?.ownsSystemManager(self) == true { owner?.audioActivated(false) } }
    func provider(_ provider: CXProvider, timedOutPerforming action: CXAction) {
        action.fail()
        if let call = action as? CXCallAction, owner?.ownsSystemUUID(call.callUUID) == true {
            answers.removeValue(forKey: call.callUUID)
            owner?.finish(permissionWaiting.remove(call.callUUID) != nil ? "permissionRequired" : "systemUnavailable")
        }
    }
}

@available(iOS 17.4, *)
@MainActor private final class NuwaxSystemCalls: NSObject, NuwaxSystemCalling, @preconcurrency ConversationManagerDelegate {
    private weak var owner: NuwaxVoipBridge?
    private let manager: ConversationManager
    private var registry = NuwaxVoipSystemCallRegistry()
    private var ending: [UUID: Task<Void, Never>] = [:]
    private var joining: [UUID: JoinConversationAction] = [:]
    private var answering = Set<UUID>()
    private var answerRequested = Set<UUID>()
    private var answerModes: [UUID: String] = [:]
    private var permissionRequests = Set<UUID>()
    private var permissionWaiting = Set<UUID>()
    init(owner: NuwaxVoipBridge) {
        self.owner = owner
        manager = ConversationManager(configuration: .init(ringtoneName: "nuwax_voip_ring.wav", iconTemplateImageData: nil,
            maximumConversationGroups: 1, maximumConversationsPerConversationGroup: 1,
            includesConversationInRecents: false, supportsVideo: true, supportedHandleTypes: [.generic]))
        super.init(); manager.delegate = self
    }
    func reportIncoming(_ payload: [AnyHashable: Any], uuid: UUID, requiredByPushKit: Bool,
                        completion: @escaping NuwaxVoipPushWork.ReportCompletion) {
        Task { @MainActor in
            do {
                try await reportIncoming(payload, uuid: uuid, requiredByPushKit: requiredByPushKit)
                completion(.success(()))
            } catch {
                completion(.failure(error))
            }
        }
    }

    private func reportIncoming(_ payload: [AnyHashable: Any], uuid: UUID, requiredByPushKit: Bool = false) async throws {
        if !requiredByPushKit && registry.isReported(uuid) {
            if registry.hasEnded(uuid) { end(uuid: uuid) }
            else { owner?.systemIncomingReady(uuid) }
            return
        }
        let run = registry.beginIncomingReport(uuid, requiredByPushKit: requiredByPushKit)
        // A late PushKit delivery still requires a system reporting attempt;
        // the tombstone prevents media/registration revival and closes it again.
        guard run != nil || (requiredByPushKit && registry.hasEnded(uuid)) else { return }
        if !requiredByPushKit && manager.conversations.contains(where: { $0.uuid == uuid }) {
            registry.registrationReported(uuid, generation: registry.generation)
            if registry.hasEnded(uuid) { end(uuid: uuid) }
            else { owner?.systemIncomingReady(uuid) }
            return
        }
        let name = NuwaxVoipPushInvitation.systemCallerName(payload) ?? "Nuwax"
        let handle = Handle(type: .generic, value: payload["handle"] as? String ?? name, displayName: name)
        trace("incoming report requested")
        do {
            try await manager.reportNewIncomingConversation(uuid: uuid, update: .init(members: [handle], capabilities: payload["mediaType"] as? String == "video" ? [.video, .pausing] : [.pausing]))
            registry.registrationReported(uuid, generation: run ?? registry.generation)
            trace("incoming report accepted")
            if run.map({ registry.registrationIsCurrent(uuid, generation: $0) }) != true || owner?.ownsSystemManager(self) != true { end(uuid: uuid) }
            else { owner?.systemIncomingReady(uuid) }
        } catch {
            // The required reporting attempt may legitimately return "UUID
            // exists" after the online path won. It must not end that call.
            if requiredByPushKit && NuwaxVoipCallPolicy.isDuplicateIncomingReport(error)
                && (registry.isReported(uuid) || manager.conversations.contains(where: { $0.uuid == uuid })) {
                registry.registrationReported(uuid, generation: run ?? registry.generation)
                if registry.hasEnded(uuid) { end(uuid: uuid) }
                else { owner?.systemIncomingReady(uuid) }
                return
            }
            traceFailure("incoming report failed", error: error)
            if let run { registry.registrationFailed(uuid, generation: run) }
            throw error
        }
    }
    func register(_ snapshot: [String: Any], uuid: UUID, incoming: Bool) {
        let run = incoming ? nil : registry.beginRegistration(uuid)
        if !incoming && run == nil { return }
        Task {
            do {
                if incoming { try await reportIncoming(snapshot, uuid: uuid) }
                else if let run {
                    guard registry.registrationIsCurrent(uuid, generation: run), owner?.ownsSystemUUID(uuid) == true else { end(uuid: uuid); return }
                    let handle = Handle(type: .generic, value: snapshot["callId"] as? String ?? uuid.uuidString, displayName: snapshot["calleeDisplayName"] as? String ?? "Nuwax")
                    try await manager.perform([StartConversationAction(conversationUUID: uuid, handles: [handle], isVideo: snapshot["mediaType"] as? String == "video")])
                    registry.registrationReported(uuid, generation: run)
                    if !registry.registrationIsCurrent(uuid, generation: run) || owner?.ownsSystemUUID(uuid) != true { end(uuid: uuid) }
                }
            } catch {
                if owner?.ownsSystemManager(self) == true && owner?.ownsSystemUUID(uuid) == true {
                    if incoming { owner?.systemIncomingFailed(uuid, error: error) }
                    else { owner?.finish("systemUnavailable") }
                }
            }
        }
    }
    func isPresented(uuid: UUID) -> Bool { registry.isReported(uuid) && !registry.hasEnded(uuid) }

    func updateIncomingCallerName(_ name: String, uuid: UUID) {
        guard isPresented(uuid: uuid),
              let conversation = manager.conversations.first(where: { $0.uuid == uuid }),
              conversation.state != .left else { return }
        let handle = Handle(type: .generic, value: name, displayName: name)
        let capabilities: Conversation.Capabilities? = owner?.isMeetingSystemCall(uuid) == true ? [.video, .pausing] : nil
        manager.reportConversationEvent(.conversationUpdated(.init(members: [handle], capabilities: capabilities)), for: conversation)
    }
    func requestAnswer(uuid: UUID, mediaType: String) {
        guard owner?.validatedSystemUUID(uuid) == true, !registry.hasEnded(uuid), joining[uuid] == nil, !answering.contains(uuid), answerRequested.insert(uuid).inserted else { return }
        answerModes[uuid] = mediaType
        Task {
            do { try await manager.perform([JoinConversationAction(conversationUUID: uuid)]) }
            catch {
                answerRequested.remove(uuid)
                if owner?.ownsSystemManager(self) == true && owner?.validatedSystemUUID(uuid) == true { owner?.finish("systemUnavailable") }
            }
        }
    }
    func requestMute(uuid: UUID, muted: Bool) {
        guard owner?.validatedSystemUUID(uuid) == true, isPresented(uuid: uuid) else { return }
        Task {
            do { try await manager.perform([MuteConversationAction(conversationUUID: uuid, isMuted: muted)]) }
            catch { if owner?.validatedSystemUUID(uuid) == true { owner?.mediaControlFailed() } }
        }
    }
    func mediaConnected(uuid: UUID) {
        trace("media connected")
        joining.removeValue(forKey: uuid)?.fulfill(dateConnected: Date())
        if let conversation = manager.conversations.first(where: { $0.uuid == uuid }) { manager.reportConversationEvent(.conversationStartedConnecting(Date()), for: conversation) }
    }
    func peerMediaReady(uuid: UUID) {
        guard owner?.validatedSystemUUID(uuid) == true, !registry.hasEnded(uuid) else { return }
        if let conversation = manager.conversations.first(where: { $0.uuid == uuid }) { manager.reportConversationEvent(.conversationConnected(Date()), for: conversation) }
    }
    func end(uuid: UUID) {
        registry.markEnded(uuid)
        joining.removeValue(forKey: uuid)?.fail()
        answering.remove(uuid); answerRequested.remove(uuid); answerModes.removeValue(forKey: uuid); permissionRequests.remove(uuid); permissionWaiting.remove(uuid)
        // Filtered/failed incoming reports have no system call to end. Keep the
        // tombstone so a pending successful report will close on completion.
        guard registry.isReported(uuid) else { trace("end tombstoned before report"); return }
        guard ending[uuid] == nil else { return }
        let run = registry.generation
        ending[uuid] = Task { @MainActor [weak self] in
            guard let self, self.registry.generation == run else { return }
            defer { if self.registry.generation == run { self.ending.removeValue(forKey: uuid) } }
            if self.manager.conversations.first(where: { $0.uuid == uuid })?.state == .left { self.registry.systemEnded(uuid); return }
            do { try await self.manager.perform([EndConversationAction(conversationUUID: uuid)]) }
            catch {
                if let conversation = self.manager.conversations.first(where: { $0.uuid == uuid }), conversation.state != .left {
                    self.manager.reportConversationEvent(.conversationEnded(Date(), .remoteEnded), for: conversation)
                }
                self.traceFailure("end action rejected", error: error)
                self.registry.systemEnded(uuid)
            }
        }
        // perform + typed fulfill is the primary route. Reporting ended before
        // the transaction completed removed the UUID and rejected that action.
        trace("end reported")
    }
    func invalidate() {
        registry.reset()
        for task in ending.values { task.cancel() }; ending = [:]
        for action in joining.values { action.fail() }; manager.invalidate(); joining = [:]; answerModes = [:]; answering = []; answerRequested = []; permissionRequests = []; permissionWaiting = []
    }
    private func trace(_ stage: String) {
        #if DEBUG
        NSLog("[NuwaxVoipSystem] %@ active=%ld total=%ld", stage, manager.conversations.filter { $0.state != .left }.count, manager.conversations.count)
        #endif
    }
    private func traceFailure(_ stage: String, error: Error) {
        #if DEBUG
        // Only structured error identifiers: localized descriptions can include
        // peer data or request details and must not enter diagnostic logs.
        let failure = error as NSError
        NSLog("[NuwaxVoipSystem] %@ domain=%@ code=%ld", stage, failure.domain, failure.code)
        #endif
    }
    private func reconcileSystemConversations() {
        let run = registry.generation
        Task { @MainActor [weak self] in
            guard let self, self.registry.generation == run, self.owner?.ownsSystemManager(self) == true else { return }
            for conversation in self.manager.conversations where conversation.state != .left && conversation.state != .leaving {
                if self.registry.hasEnded(conversation.uuid) || self.owner?.ownsSystemUUID(conversation.uuid) != true {
                    if !self.registry.hasEnded(conversation.uuid) { self.registry.registrationReported(conversation.uuid, generation: run) }
                    self.end(uuid: conversation.uuid)
                }
            }
            self.trace("system conversations reconciled")
        }
    }
    func invitationReady(uuid: UUID) {
        guard let owner, owner.ownsSystemManager(self), owner.validatedSystemUUID(uuid),
              let join = joining[uuid], !registry.hasEnded(uuid), !answering.contains(uuid), !permissionRequests.contains(uuid) else { return }
        guard join.timeoutDate > Date() else { owner.finish("permissionRequired"); return }
        if owner.isMeetingSystemCall(uuid) {
            // Meeting answer opens the meeting page; it does not start a 1:1 call.
            answering.insert(uuid); permissionWaiting.remove(uuid); answerModes.removeValue(forKey: uuid)
            joining.removeValue(forKey: uuid)?.fulfill(dateConnected: Date())
            owner.meetingAccepted(uuid)
            return
        }
        let media = owner.incomingAnswerMediaType(answerModes[uuid])
        switch owner.permissionPlan(media) {
        case .foreground: permissionWaiting.insert(uuid); owner.permissionPending(mediaType: media); return
        case .settings: owner.permissionFailed(); return
        case .request:
            permissionRequests.insert(uuid); permissionWaiting.insert(uuid); owner.permissionPending(mediaType: media)
            NuwaxVoipBridge.requestPermissions(media) { [weak self] granted in
                Task { @MainActor in
                    guard let self else { return }
                    self.permissionRequests.remove(uuid)
                    guard self.owner?.ownsSystemManager(self) == true, self.owner?.validatedSystemUUID(uuid) == true, self.joining[uuid] != nil, !self.registry.hasEnded(uuid) else { return }
                    if granted || self.owner?.permissionPlan(media) == .ready { self.invitationReady(uuid: uuid) }
                    else { self.owner?.permissionFailed() }
                }
            }
            return
        case .ready: break
        }
        answering.insert(uuid); permissionWaiting.remove(uuid)
        answerModes.removeValue(forKey: uuid)
        Task {
            guard owner.validatedSystemUUID(uuid) else { joining.removeValue(forKey: uuid)?.fail(); answering.remove(uuid); return }
            guard owner.prepareSystemAudio() else {
                joining.removeValue(forKey: uuid)?.fail()
                owner.finish("systemUnavailable")
                return
            }
            if await owner.action("accept", answerMediaType: media) != true {
                joining.removeValue(forKey: uuid)?.fail(); answering.remove(uuid); answerRequested.remove(uuid)
                if owner.validatedSystemUUID(uuid) { owner.finish("actionFailed") }
            }
        }
    }
    func resumePendingAnswer() { for uuid in Array(joining.keys) { invitationReady(uuid: uuid) } }
    func conversationManager(_ manager: ConversationManager, perform action: ConversationAction) {
        if let end = action as? EndConversationAction {
            trace("end action received")
            registry.markEnded(end.conversationUUID)
            registry.systemEnded(end.conversationUUID)
            // Complete the OS action before any business/network work.
            end.fulfill(dateEnded: Date())
            trace("end action fulfilled")
            if owner?.ownsSystemManager(self) == true && owner?.ownsSystemUUID(end.conversationUUID) == true {
                owner?.endSystemCall(end.conversationUUID)
            }
            return
        }
        guard owner?.ownsSystemManager(self) == true, owner?.ownsSystemUUID(action.conversationUUID) == true, !registry.hasEnded(action.conversationUUID) else { action.fail(); return }
        if let join = action as? JoinConversationAction {
            trace("join action received")
            answerRequested.remove(join.conversationUUID)
            guard joining[join.conversationUUID] == nil, !answering.contains(join.conversationUUID) else { action.fail(); return }
            joining[join.conversationUUID] = join
            invitationReady(uuid: join.conversationUUID)
        } else if let start = action as? StartConversationAction {
            guard let owner, owner.prepareSystemAudio() else { start.fail(); owner?.finish("systemUnavailable"); return }
            start.fulfill(dateStarted: Date())
        }
        else if let mute = action as? MuteConversationAction { Task {
            guard owner?.ownsSystemUUID(action.conversationUUID) == true else { action.fail(); return }
            if await owner?.setMicrophone(!mute.isMuted) == true { action.fulfill() } else { action.fail() }
        } }
        else if let pause = action as? PauseConversationAction { owner?.pauseAudio(pause.isPaused); pause.fulfill() }
        else { action.fail() }
    }
    func conversationManager(_ manager: ConversationManager, conversationChanged conversation: Conversation) {
        trace("conversation changed")
        reconcileSystemConversations()
    }
    func conversationManagerDidBegin(_ manager: ConversationManager) { trace("system manager began"); reconcileSystemConversations() }
    func conversationManagerDidReset(_ manager: ConversationManager) { if owner?.ownsSystemManager(self) == true { owner?.systemReset() } }
    func conversationManager(_ manager: ConversationManager, timedOutPerforming action: ConversationAction) {
        let needsPermission = permissionWaiting.remove(action.conversationUUID) != nil
        action.fail(); joining.removeValue(forKey: action.conversationUUID)
        answering.remove(action.conversationUUID); answerRequested.remove(action.conversationUUID)
        if owner?.ownsSystemManager(self) == true && owner?.ownsSystemUUID(action.conversationUUID) == true { owner?.finish(needsPermission ? "permissionRequired" : "systemUnavailable") }
    }
    func conversationManager(_ manager: ConversationManager, didActivate audioSession: AVAudioSession) { if owner?.ownsSystemManager(self) == true { trace("audio activated"); owner?.audioActivated(true) } }
    func conversationManager(_ manager: ConversationManager, didDeactivate audioSession: AVAudioSession) { if owner?.ownsSystemManager(self) == true { trace("audio deactivated"); owner?.audioActivated(false) } }
}
