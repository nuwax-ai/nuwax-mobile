import Foundation
import CoreFoundation

/// PushKit display data is untrusted. Media/action authorization still comes from the authenticated API.
struct NuwaxVoipPushInvitation {
    let scene: String
    let callId: String
    let calleeId: String
    let expiresAt: Double
    let mediaType: String
    let displayName: String
    let senderAvatar: String?
    let isSignalPush: Bool
    let convId: String?
    let msgId: String?
    /// Meeting-only fields. They never authorize media; they only locate the invite.
    let inviteId: String?
    let roomName: String?
    let title: String?

    var systemKey: String { inviteId.map(Self.meetingSystemKey) ?? callId }

    static func meetingSystemKey(_ inviteId: String) -> String { "meeting:\(inviteId)" }

    init?(_ raw: [AnyHashable: Any], userId: String, business: Bool, now: Double,
          requiredRegistrationId: String? = nil, pushBusinessEnvironment: String? = nil) {
        var payload = raw
        // Getui's VoIP custom payload can be a dictionary or a JSON string.
        if raw["callId"] == nil {
            if let nested = raw["payload"] as? [AnyHashable: Any] { payload = nested }
            else if let json = raw["payload"] as? String, let data = json.data(using: .utf8),
                    let nested = try? JSONSerialization.jsonObject(with: data) as? [String: Any] { payload = nested }
        }
        if let requiredRegistrationId,
           requiredRegistrationId.isEmpty || payload["routeRegistrationId"] as? String != requiredRegistrationId { return nil }
        if let received = payload["pushEnvironment"],
           received as? String != pushBusinessEnvironment || pushBusinessEnvironment == nil { return nil }
        let scene = payload["scene"] as? String ?? "call"
        guard scene == "call" || scene == "meeting" else { return nil }
        let signalPush = payload["inviteSource"] as? String == "signal"
        let idPattern = signalPush ? #"^[A-Za-z0-9._-]{1,64}\z"# : #"^[A-Za-z0-9_-]{1,128}\z"#
        let rawCallId = payload["callId"] as? String ?? (scene == "meeting" ? payload["inviteId"] as? String : nil)
        guard let id = rawCallId,
              id.range(of: idPattern, options: .regularExpression) != nil,
              !userId.isEmpty, let callee = payload["calleeId"] as? String, callee == userId,
              let expiry = payload["expiresAt"] as? NSNumber, CFGetTypeID(expiry) != CFBooleanGetTypeID(),
              expiry.doubleValue.isFinite, expiry.doubleValue.rounded() == expiry.doubleValue,
              expiry.doubleValue > now, expiry.doubleValue <= now + 65_000,
              let media = payload["mediaType"] as? String, ["audio", "video"].contains(media) else { return nil }
        // Transport int64 IDs as strings. Reject numbers that may already have been rounded by a sender.
        let conv = Self.locator(payload["convId"]), msg = Self.locator(payload["msgId"])
        if signalPush {
            guard business, scene == "meeting", requiredRegistrationId != nil,
                  let pushBusinessEnvironment, payload["pushEnvironment"] as? String == pushBusinessEnvironment,
                  payload["type"] as? String == "voip", payload["inviteId"] as? String == id,
                  payload["convId"] == nil, payload["msgId"] == nil else { return nil }
        } else if business && (conv == nil || msg == nil || payload["type"] as? String != "voip") {
            return nil
        }
        var invite: String?
        var room: String?
        var meetingTitle: String?
        if signalPush {
            invite = id
        } else if scene == "meeting" {
            guard let value = payload["inviteId"] as? String,
                  value.range(of: "^[A-Za-z0-9._-]{1,128}\\z", options: .regularExpression) != nil,
                  let roomValue = payload["roomName"] as? String,
                  roomValue.range(of: "^[A-Za-z0-9._-]{1,128}\\z", options: .regularExpression) != nil,
                  let titleValue = payload["title"] as? String, !titleValue.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            else { return nil }
            invite = value; room = roomValue; meetingTitle = titleValue
        }
        self.scene = scene
        isSignalPush = signalPush
        callId = id; calleeId = callee; expiresAt = expiry.doubleValue; mediaType = media
        convId = conv; msgId = msg
        inviteId = invite; roomName = room; title = meetingTitle
        displayName = Self.callerName(excluding: [id], payload["senderName"],
                                      payload["callerDisplayName"], payload["displayName"]) ?? "Nuwax"
        senderAvatar = Self.avatarReference(payload["senderAvatar"])
    }

    static func avatarReference(_ value: Any?) -> String? {
        guard let avatar = NuwaxVoipClientPolicy.avatarURL(value), avatar.utf8.count <= 256,
              avatar.range(of: #"\A(?:https://[A-Za-z0-9.-]+(?::[0-9]{1,5})?/|/api/(?:user/avatar|f)/)[A-Za-z0-9._~%/+-]+\z"#,
                           options: .regularExpression) != nil,
              avatar.range(of: #"(?i)%2e|%2f|%5c|/\.{1,2}(?:/|\z)"#, options: .regularExpression) == nil else { return nil }
        return avatar
    }

    func backfillCallerAvatar(_ call: [String: Any], now: Double) -> [String: Any]? {
        guard scene == "call", expiresAt > now, let convId, let msgId, let senderAvatar,
              call["protocol"] as? String == "im-voip-v1", call["callId"] as? String == callId,
              call["convId"] as? String == convId, call["msgId"] as? String == msgId,
              call["calleeId"] as? String == calleeId else { return nil }
        // The callee can answer a video invitation with audio only.
        if call["state"] as? String == "ringing", call["mediaType"] as? String != mediaType { return nil }
        return NuwaxVoipClientPolicy.backfillCallerAvatar(call, from: senderAvatar)
    }

    init?(meetingMessage message: [String: Any], userId: String, now: Double) {
        guard let sender = Self.responseId(message["senderId"]), sender != userId,
              let conv = Self.responseId(message["convId"]), let msg = Self.responseId(message["msgId"]),
              let sent = message["sendTime"] as? NSNumber, let body = message["body"] as? [String: Any],
              let inviteId = body["inviteId"] as? String, let room = body["roomName"] as? String,
              let media = body["mediaType"] as? String, let title = body["title"] as? String else { return nil }
        self.init(["type": "voip", "scene": "meeting", "callId": "meeting-\(msg)", "calleeId": userId,
                   "convId": conv, "msgId": msg, "inviteId": inviteId, "roomName": room,
                   "mediaType": media, "title": String(title.trimmingCharacters(in: .whitespacesAndNewlines).prefix(80)),
                   "displayName": message["senderName"] as? String ?? "Nuwax", "expiresAt": sent.doubleValue + 60_000],
                  userId: userId, business: true, now: now)
        guard matches(message, now: now) else { return nil }
    }

    // The authenticated IM socket already identifies the recipient of this event.
    // PushKit still requires message coordinates and authenticated message lookup.
    init?(meetingSignal signal: [String: Any], userId: String, now: Double) {
        guard let sender = Self.responseId(signal["fromUserId"]), sender != userId,
              let sent = signal["sentAt"] as? NSNumber, CFGetTypeID(sent) != CFBooleanGetTypeID(),
              sent.doubleValue > 0, sent.doubleValue <= now + 5_000,
              let invite = signal["inviteId"] as? String, let room = signal["roomName"] as? String,
              let media = signal["mediaType"] as? String else { return nil }
        let title = (signal["title"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        self.init(["scene": "meeting", "callId": invite.replacingOccurrences(of: ".", with: "_"),
                   "calleeId": userId, "inviteId": invite, "roomName": room,
                   "mediaType": media, "title": String((title.isEmpty ? room : title).prefix(80)),
                   "displayName": signal["fromName"] as? String ?? "", "expiresAt": sent.doubleValue + 60_000],
                  userId: userId, business: false, now: now)
    }

    func verifiedMeetingSignal(_ signal: [String: Any], now: Double) -> Self? {
        guard isSignalPush, expiresAt > now,
              let verified = Self(meetingSignal: signal, userId: calleeId, now: now),
              verified.inviteId == inviteId, verified.mediaType == mediaType, verified.expiresAt == expiresAt else { return nil }
        return verified
    }

    func report(labels: [String: Any]) -> [String: Any] {
        // 系统接听布局不可定制；显示会议语义和会议号，不把业务 inviteId 当电话号码。
        let meetingLabel = labels["meetingInvitation"] as? String ?? "会议邀请"
        let numberLabel = labels["meetingNumber"] as? String ?? "会议号"
        let meeting = scene == "meeting"
        let meetingName = title.map { "\(meetingLabel) · \($0)" } ?? meetingLabel
        let meetingHandle = roomName.map { "\(numberLabel) \($0)" } ?? meetingLabel
        return ["callId": callId,
                "displayName": meeting ? meetingName : displayName,
                "handle": meeting ? meetingHandle : displayName,
                // Meetings have a visual room and screen sharing. Use the system's
                // video answer flow so it can unlock into the App.
                "mediaType": meeting ? "video" : mediaType, "scene": scene]
    }

    static func callerName(excluding identifiers: [String], _ candidates: Any?...) -> String? {
        for candidate in candidates {
            guard let name = (candidate as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
                  !name.isEmpty, !identifiers.contains(name) else { continue }
            return String(name.prefix(80))
        }
        return nil
    }

    static func systemCallerName(_ payload: [AnyHashable: Any]) -> String? {
        let identifiers = [payload["callId"], payload["callerId"]].compactMap { $0 as? String }
        return callerName(excluding: identifiers, payload["callerDisplayName"], payload["displayName"], payload["senderName"])
    }

    func matches(_ message: [String: Any], now: Double) -> Bool {
        scene == "meeting" ? matchesMeeting(message, now: now) : matchesCall(message, now: now)
    }

    func matchesCallSignal(callID: String, conversationID: String, messageID: String) -> Bool {
        scene == "call" && convId == conversationID && NuwaxVoipCallPolicy.matches(
            signalID: callID, messageID: messageID, callID: callId, callMessageID: msgId ?? ""
        )
    }

    private func matchesCall(_ message: [String: Any], now: Double) -> Bool {
        guard let body = message["body"] as? [String: Any], body["callId"] as? String == callId,
              body["mediaType"] as? String == mediaType, message["msgType"] as? String == "voip",
              Self.responseId(message["convId"]) == convId, Self.responseId(message["msgId"]) == msgId,
              let sent = message["sendTime"] as? NSNumber else { return false }
        return expiresAt > now && sent.doubleValue > 0 && sent.doubleValue <= now + 5_000
            && sent.doubleValue + 60_000 > now && expiresAt <= sent.doubleValue + 60_000
    }

    /// Message-backed PushKit invites use the push as a locator for the verified IM message.
    private func matchesMeeting(_ message: [String: Any], now: Double) -> Bool {
        guard let body = message["body"] as? [String: Any],
              message["msgType"] as? String == "meeting_invite",
              (message["senderType"] as? Int ?? 1) == 1, (message["msgStatus"] as? Int ?? 1) == 1,
              body["silent"] as? Bool != true, body["silent"] as? String != "true",
              let expectedInvite = inviteId, body["inviteId"] as? String == expectedInvite,
              let expectedRoom = roomName, body["roomName"] as? String == expectedRoom,
              Self.responseId(message["convId"]) == convId, Self.responseId(message["msgId"]) == msgId,
              let sent = message["sendTime"] as? NSNumber else { return false }
        return expiresAt > now && sent.doubleValue > 0 && sent.doubleValue <= now + 5_000
            && sent.doubleValue + 60_000 > now && expiresAt <= sent.doubleValue + 60_000
    }

    private static func locator(_ raw: Any?) -> String? {
        guard let value = raw as? String, value.range(of: "^[1-9][0-9]{0,18}$", options: .regularExpression) != nil,
              Int64(value) != nil else { return nil }
        return value
    }
    private static func responseId(_ raw: Any?) -> String? {
        if let value = raw as? String { return locator(value) }
        if let value = raw as? NSNumber, CFGetTypeID(value) != CFBooleanGetTypeID(),
           !["f", "d"].contains(String(cString: value.objCType)) { return locator(value.stringValue) }
        return nil
    }
}
