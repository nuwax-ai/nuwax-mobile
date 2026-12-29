import XCTest
@testable import VoipPush

final class ClientStateTests: XCTestCase {
    func testRingbackOnlyWhileThisDeviceIsWaitingForThePeer() {
        var call: [String: Any] = ["state": "ringing", "callerId": "alice", "callerDeviceId": "a1", "expiresAt": 100.0]
        func allowed(user: String = "alice", device: String = "a1", now: Double = 50,
                     peerReady: Bool = false, pending: Bool = false) -> Bool {
            NuwaxVoipClientPolicy.canPlayRingback(call: call, userID: user, deviceID: device, now: now,
                                                  peerReady: peerReady, routePending: pending)
        }
        XCTAssertTrue(allowed())
        XCTAssertFalse(allowed(user: "bob"))
        XCTAssertFalse(allowed(device: "a2"))
        XCTAssertFalse(allowed(now: 100))
        XCTAssertFalse(allowed(peerReady: true))
        XCTAssertFalse(allowed(pending: true))
        for state in ["connecting", "active", "ended"] {
            call["state"] = state
            XCTAssertFalse(allowed(), state)
        }
    }

    func testAudioRepairRespectsSelectedRouteAndHeadsetChanges() {
        func restore(_ choice: String?, external: Bool = false, inputs: [String] = []) -> String? {
            NuwaxVoipClientPolicy.routeAfterAudioRepair(chosen: choice, externalOutput: external, availableInputs: inputs)
        }
        XCTAssertNil(restore(nil))
        XCTAssertEqual(restore("speaker"), "speaker")
        XCTAssertEqual(restore("earpiece"), "earpiece")
        XCTAssertNil(restore("speaker", external: true))
        XCTAssertEqual(restore("bt1", inputs: ["bt1"]), "bt1")
        XCTAssertNil(restore("bt1", inputs: ["bt2"]))
        XCTAssertNil(restore("bt1", external: true, inputs: ["bt1", "bt2"]))
    }

    func testCloudHostCanSelectUniPushWithoutACustomProviderKey() {
        let getui = ["appid": "fixture-app", "appKey": "fixture-key", "appSecret": "fixture-secret"]
        XCTAssertEqual(NuwaxVoipClientPolicy.pushProvider(info: ["getui": getui]), "unipush")
        XCTAssertEqual(NuwaxVoipClientPolicy.pushProvider(info: ["getui": getui, "NuwaxVoipPushProvider": "apns"]), "apns")
        XCTAssertEqual(NuwaxVoipClientPolicy.pushProvider(info: ["NuwaxVoipPushProvider": "unipush"]), "unipush")
        XCTAssertEqual(NuwaxVoipClientPolicy.pushProvider(info: ["getui": ["appid": "fixture-app"]]), "")
    }

    func testCloudPushEnvironmentUsesProfileOrAppStoreDefault() throws {
        func profile(_ environment: String) throws -> Data {
            let data = try PropertyListSerialization.data(fromPropertyList: ["Entitlements": ["aps-environment": environment]], format: .xml, options: 0)
            return Data([0, 1]) + data + Data([2, 3])
        }
        XCTAssertEqual(NuwaxVoipClientPolicy.pushEnvironment(profile: try profile("development"), explicit: nil), "development")
        XCTAssertEqual(NuwaxVoipClientPolicy.pushEnvironment(profile: try profile("production"), explicit: nil), "production")
        XCTAssertEqual(NuwaxVoipClientPolicy.pushEnvironment(profile: nil, explicit: nil), "production")
        XCTAssertEqual(NuwaxVoipClientPolicy.pushEnvironment(profile: nil, explicit: "development"), "development")
        XCTAssertNil(NuwaxVoipClientPolicy.pushEnvironment(profile: Data("invalid".utf8), explicit: nil))
        XCTAssertNil(NuwaxVoipClientPolicy.pushEnvironment(profile: nil, explicit: "invalid"))
    }
    func testNativeRestoreAndUiBootstrapShareTransportOnlyForTheSameCredentials() {
        let native = [
            "apiBaseUrl": "https://test.example", "userId": "user-a", "deviceId": "phone-a",
            "accessToken": "test-token", "protocol": "im-voip-v1", "pushBusinessEnvironment": "test",
            "scope": "native-restore"
        ]
        var ui = native
        ui["scope"] = "app-ui"
        XCTAssertTrue(NuwaxVoipClientPolicy.sharesTransport(native, ui))
        for key in ["apiBaseUrl", "userId", "deviceId", "accessToken", "protocol", "pushBusinessEnvironment"] {
            var changed = ui
            changed[key] = "different"
            XCTAssertFalse(NuwaxVoipClientPolicy.sharesTransport(native, changed), key)
        }
        XCTAssertFalse(NuwaxVoipClientPolicy.sharesTransport([:], [:]))
    }

    func testQASignedHostRejectsStoredProductionContext() {
        let testOrigin = "https://testagent.xspaceagi.com"
        XCTAssertTrue(NuwaxVoipClientPolicy.allowsOrigin(testOrigin, pinnedOrigin: testOrigin))
        XCTAssertFalse(NuwaxVoipClientPolicy.allowsOrigin("https://agent.nuwax.com", pinnedOrigin: testOrigin))
        XCTAssertFalse(NuwaxVoipClientPolicy.allowsOrigin(testOrigin + ".untrusted", pinnedOrigin: testOrigin))
        XCTAssertFalse(NuwaxVoipClientPolicy.allowsOrigin(testOrigin, pinnedOrigin: ""))
        XCTAssertTrue(NuwaxVoipClientPolicy.allowsOrigin("https://enterprise.example", pinnedOrigin: nil))
    }

    func testMeetingCloudAcceptsOnlyTheEndpointForTheActiveEnvironment() {
        let test = "https://testagent.xspaceagi.com"
        let production = "https://agent.nuwax.com"
        let enterprise = "https://company.example"
        let testCloud = "https://env-00jy6ydc5dxi.dev-hz.cloudbasefunction.cn/push-send-test"
        let productionCloud = "https://env-00jy6ydc5dxi.dev-hz.cloudbasefunction.cn/push-send"
        XCTAssertEqual(NuwaxVoipClientPolicy.meetingCloudURL(origin: test, environment: "test", address: testCloud)?.absoluteString, testCloud)
        for origin in [production, enterprise] {
            XCTAssertEqual(NuwaxVoipClientPolicy.meetingCloudURL(origin: origin, environment: "production", address: productionCloud)?.absoluteString, productionCloud)
            XCTAssertNil(NuwaxVoipClientPolicy.meetingCloudURL(origin: origin, environment: "production", address: testCloud))
        }
        XCTAssertNil(NuwaxVoipClientPolicy.meetingCloudURL(origin: test, environment: "production", address: productionCloud))
        XCTAssertNil(NuwaxVoipClientPolicy.meetingCloudURL(origin: production, environment: "production", address: productionCloud + "?redirect=1"))
    }

    func testMissingCallerAvatarUsesTheMatchedActiveContactWithoutChangingCallState() throws {
        let call: [String: Any] = ["callId": "call-a", "callerId": "42", "state": "active",
                                   "version": 3, "callerAvatar": " "]
        let contacts: [[String: Any]] = [
            ["userId": 18, "subjectType": 1, "status": 1, "avatar": "/api/f/other.png"],
            ["userId": "42", "subjectType": 2, "status": 1, "avatar": "/api/f/agent.png"],
            ["userId": "42", "subjectType": 1, "status": 2, "avatar": "/api/f/pending.png"],
            ["userId": 42, "subjectType": 1, "status": 1, "avatar": " /api/f/caller.png "]
        ]
        let updated = try XCTUnwrap(NuwaxVoipClientPolicy.backfillCallerAvatar(call, callID: "call-a", callerID: "42", contacts: contacts))
        XCTAssertEqual(updated["callerAvatar"] as? String, "/api/f/caller.png")
        XCTAssertEqual(updated["state"] as? String, "active")
        XCTAssertEqual(updated["version"] as? Int, 4)
        XCTAssertNil(NuwaxVoipClientPolicy.backfillCallerAvatar(updated, callID: "call-a", callerID: "42", contacts: contacts))
        XCTAssertNil(NuwaxVoipClientPolicy.backfillCallerAvatar(call, callID: "call-b", callerID: "42", contacts: contacts))
        XCTAssertNil(NuwaxVoipClientPolicy.backfillCallerAvatar(call, callID: "call-a", callerID: "18", contacts: contacts))
        XCTAssertNil(NuwaxVoipClientPolicy.backfillCallerAvatar(call, callID: "call-a", callerID: "42", contacts: Array(contacts.dropLast())))
    }

    func testDuplicateVerifiedInvitationCanFillOnlyTheSameCallersAvatar() throws {
        let call: [String: Any] = ["protocol": "im-voip-v1", "callId": "call-a", "convId": "1", "msgId": "2",
                                   "callerId": "42", "calleeId": "43", "mediaType": "video", "version": 3, "state": "active"]
        var duplicate = call
        duplicate["version"] = 1
        duplicate["state"] = "ringing"
        duplicate["callerAvatar"] = "/api/f/caller.png"
        let updated = try XCTUnwrap(NuwaxVoipClientPolicy.backfillCallerAvatar(call, from: duplicate))
        XCTAssertEqual(updated["callerAvatar"] as? String, "/api/f/caller.png")
        XCTAssertEqual(updated["state"] as? String, "active")
        XCTAssertEqual(updated["version"] as? Int, 4)
        duplicate["callerId"] = "44"
        XCTAssertNil(NuwaxVoipClientPolicy.backfillCallerAvatar(call, from: duplicate))
    }

    func testFirstAnswerRequiresForegroundOnlyWhenPermissionUndetermined() {
        XCTAssertEqual(NuwaxVoipClientPolicy.permissionPlan(microphone: .notDetermined, camera: .denied, video: false, foreground: false), .foreground)
        XCTAssertEqual(NuwaxVoipClientPolicy.permissionPlan(microphone: .notDetermined, camera: .denied, video: false, foreground: true), .request)
        XCTAssertEqual(NuwaxVoipClientPolicy.permissionPlan(microphone: .authorized, camera: .denied, video: false, foreground: false), .ready)
        XCTAssertEqual(NuwaxVoipClientPolicy.permissionPlan(microphone: .authorized, camera: .denied, video: true, foreground: true), .settings)
        XCTAssertEqual(NuwaxVoipClientPolicy.permissionPlan(microphone: .denied, camera: .notDetermined, video: false, foreground: true), .settings)
    }
    func testForegroundCallsCanUseAppAudioOnlyBeforeSystemPresentation() {
        for (business, foreground, outgoing, optionalReports, systemInvitation, expected) in [
            (true, true, true, false, false, true),
            (true, true, false, true, false, true),
            (true, true, false, false, false, false),
            (true, true, false, true, true, false),
            (true, false, false, true, false, false),
            (false, true, true, true, false, false)
        ] {
            XCTAssertEqual(NuwaxVoipClientPolicy.prefersAppCall(business: business, foreground: foreground,
                outgoing: outgoing, supportsOptionalReports: optionalReports, hasSystemInvitation: systemInvitation), expected)
        }
    }
    func testLockingAnAppCallDoesNotSignalCameraOff() {
        XCTAssertNil(NuwaxVoipClientPolicy.cameraPublicationUpdate(enabled: true, foreground: false, keepWhenBackgrounded: true))
        XCTAssertEqual(NuwaxVoipClientPolicy.cameraPublicationUpdate(enabled: true, foreground: true, keepWhenBackgrounded: true), true)
        XCTAssertEqual(NuwaxVoipClientPolicy.cameraPublicationUpdate(enabled: false, foreground: false, keepWhenBackgrounded: true), false)
        XCTAssertEqual(NuwaxVoipClientPolicy.cameraPublicationUpdate(enabled: false, foreground: true, keepWhenBackgrounded: true), false)
        XCTAssertEqual(NuwaxVoipClientPolicy.cameraPublicationUpdate(enabled: true, foreground: false, keepWhenBackgrounded: false), false)
    }
    func testAudioRequiresActivationAndStopsForHoldOrInterruption() {
        for (paused, interrupted, active, terminal, expected) in [
            (false, false, true, false, true), (true, false, true, false, false),
            (false, true, true, false, false), (false, false, false, false, false), (false, false, true, true, false)
        ] {
            XCTAssertEqual(NuwaxVoipClientPolicy.canRunAudio(state: "active", outgoing: false, terminal: terminal, active: active, paused: paused, interrupted: interrupted), expected)
        }
        XCTAssertFalse(NuwaxVoipClientPolicy.canRunAudio(state: "ringing", outgoing: false, terminal: false, active: true, paused: false, interrupted: false))
    }
    func testReconnectDeadlineDoesNotExtendOrAffectReplacementCall() {
        var window = NuwaxVoipReconnectWindow()
        window.begin(callID: "a", generation: 1, now: 100)
        window.begin(callID: "a", generation: 1, now: 5000)
        XCTAssertFalse(window.expired(callID: "a", generation: 1, now: 30_099))
        XCTAssertTrue(window.expired(callID: "a", generation: 1, now: 30_100))
        XCTAssertFalse(window.expired(callID: "b", generation: 1, now: 50_000))
        XCTAssertFalse(window.expired(callID: "a", generation: 2, now: 50_000))
        window.cancel()
        XCTAssertFalse(window.expired(callID: "a", generation: 1, now: 50_000))
    }
}
