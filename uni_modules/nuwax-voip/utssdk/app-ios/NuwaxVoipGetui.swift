import Foundation
import ObjectiveC

/// The offline host already embeds GeTuiSdk in DCloudUTSExtAPI. Resolve the
/// documented class methods without linking or starting a second SDK.
@MainActor enum NuwaxVoipGetui {
    static func clientId() -> String? {
        let selector = NSSelectorFromString("clientId")
        guard let sdk = sdkClass, let method = class_getClassMethod(sdk, selector) else { return nil }
        typealias Call = @convention(c) (AnyClass, Selector) -> Unmanaged<AnyObject>?
        let result = unsafeBitCast(method_getImplementation(method), to: Call.self)(sdk, selector)
        return result?.takeUnretainedValue() as? String
    }

    static func bind(_ token: Data) -> Bool {
        let selector = NSSelectorFromString("registerVoipTokenCredentials:")
        guard let sdk = sdkClass, let method = class_getClassMethod(sdk, selector) else { return false }
        typealias Call = @convention(c) (AnyClass, Selector, NSData) -> ObjCBool
        return unsafeBitCast(method_getImplementation(method), to: Call.self)(sdk, selector, token as NSData).boolValue
    }

    /// The return value is the SDK's local argument check, not a delivery or
    /// registration acknowledgement. Missing selectors fail closed.
    static func registerActivityStartToken(_ token: String) -> Bool {
        invokeLiveActivity("registerLiveActivity:pushToStartToken:sequenceNum:",
                           identifier: "NuwaxCallActivityAttributes", token: token)
    }

    static func registerActivityUpdateToken(_ token: String, activityID: String) -> Bool {
        guard activityID.range(of: "^[A-Za-z0-9+.*-]{1,128}\\z", options: .regularExpression) != nil else { return false }
        return invokeLiveActivity("registerLiveActivity:activityToken:sequenceNum:", identifier: activityID, token: token)
    }

    private static func invokeLiveActivity(_ methodName: String, identifier: String, token: String) -> Bool {
        guard token.range(of: "^[0-9a-f]{2,2048}\\z", options: .regularExpression) != nil,
              token.count % 2 == 0 else { return false }
        let selector = NSSelectorFromString(methodName)
        guard let sdk = sdkClass, let method = class_getClassMethod(sdk, selector) else { return false }
        typealias Call = @convention(c) (AnyClass, Selector, NSString, NSString, NSString) -> ObjCBool
        let sequence = UUID().uuidString as NSString
        return unsafeBitCast(method_getImplementation(method), to: Call.self)(sdk, selector, identifier as NSString, token as NSString, sequence).boolValue
    }

    static func recordReceipt(_ payload: [AnyHashable: Any]) {
        let selector = NSSelectorFromString("handleVoipNotification:")
        guard let sdk = sdkClass, let method = class_getClassMethod(sdk, selector) else { return }
        typealias Call = @convention(c) (AnyClass, Selector, NSDictionary) -> Void
        unsafeBitCast(method_getImplementation(method), to: Call.self)(sdk, selector, payload as NSDictionary)
    }

    private static var sdkClass: AnyClass? { NSClassFromString("GeTuiSdk") }
}
