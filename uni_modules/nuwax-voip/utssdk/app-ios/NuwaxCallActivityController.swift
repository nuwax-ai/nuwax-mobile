import ActivityKit
import CryptoKit
import Foundation
import UIKit

/// The host owns this controller only while the authenticated session is active.
/// Token callbacks must be sent over the authenticated device-registration channel;
/// never write them to logs or put them into a Live Activity's visible content.
@available(iOS 16.1, *)
@MainActor
final class NuwaxCallActivityController {
    typealias StartTokenHandler = (String) -> Void
    typealias UpdateTokenHandler = (_ kind: String, _ identifier: String, _ token: String) -> Void

    private var startTokenTask: Task<Void, Never>?
    private var activityTask: Task<Void, Never>?
    private var tokenTasks: [String: Task<Void, Never>] = [:]
    private var onStartToken: StartTokenHandler?
    private var onUpdateToken: UpdateTokenHandler?

    func observe(onStartToken: @escaping StartTokenHandler, onUpdateToken: @escaping UpdateTokenHandler) {
        stopObserving()
        self.onStartToken = onStartToken
        self.onUpdateToken = onUpdateToken
        for activity in Activity<NuwaxCallActivityAttributes>.activities { observeToken(activity) }
        activityTask = Task { [weak self] in
            for await activity in Activity<NuwaxCallActivityAttributes>.activityUpdates {
                guard let self, !Task.isCancelled else { return }
                self.observeToken(activity)
            }
        }
        if #available(iOS 17.2, *) {
            if let token = Activity<NuwaxCallActivityAttributes>.pushToStartToken {
                onStartToken(Self.hex(token))
            }
            startTokenTask = Task { [weak self] in
                for await token in Activity<NuwaxCallActivityAttributes>.pushToStartTokenUpdates {
                    guard let self, !Task.isCancelled else { return }
                    self.onStartToken?(Self.hex(token))
                }
            }
        }
    }

    /// Ending the session cancels local observers. The caller must also revoke
    /// its server-side tokens and end activities belonging to that session.
    func stopObserving() {
        startTokenTask?.cancel(); startTokenTask = nil
        activityTask?.cancel(); activityTask = nil
        tokenTasks.values.forEach { $0.cancel() }; tokenTasks.removeAll()
        onStartToken = nil; onUpdateToken = nil
    }

    @discardableResult
    func start(identifier: String, kind: String, state: NuwaxCallActivityAttributes.ContentState) throws -> Bool {
        guard UIApplication.shared.applicationState == .active,
              ActivityAuthorizationInfo().areActivitiesEnabled,
              Self.routeID(kind: kind, identifier: identifier) != nil else { return false }
        guard !Activity<NuwaxCallActivityAttributes>.activities.contains(where: {
            $0.attributes.identifier == identifier && $0.attributes.kind == kind
        }) else { return true }
        let activity = try Activity.request(
            attributes: NuwaxCallActivityAttributes(identifier: identifier, kind: kind),
            contentState: state,
            pushType: .token
        )
        observeToken(activity)
        return true
    }

    func update(identifier: String, kind: String, state: NuwaxCallActivityAttributes.ContentState) async {
        for activity in matching(identifier: identifier, kind: kind) { await activity.update(using: state) }
    }

    func end(identifier: String, kind: String) async {
        for activity in matching(identifier: identifier, kind: kind) {
            await activity.end(using: nil, dismissalPolicy: .immediate)
            tokenTasks.removeValue(forKey: activity.id)?.cancel()
        }
    }

    /// Call before opening observers for another account, and on logout.
    func endAll() async {
        stopObserving()
        for activity in Activity<NuwaxCallActivityAttributes>.activities {
            await activity.end(using: nil, dismissalPolicy: .immediate)
        }
    }

    private func matching(identifier: String, kind: String) -> [Activity<NuwaxCallActivityAttributes>] {
        Activity<NuwaxCallActivityAttributes>.activities.filter {
            $0.attributes.identifier == identifier && $0.attributes.kind == kind
        }
    }

    private func observeToken(_ activity: Activity<NuwaxCallActivityAttributes>) {
        guard tokenTasks[activity.id] == nil,
              Self.routeID(kind: activity.attributes.kind, identifier: activity.attributes.identifier) != nil else { return }
        let kind = activity.attributes.kind, identifier = activity.attributes.identifier
        if let token = activity.pushToken {
            onUpdateToken?(kind, identifier, Self.hex(token))
        }
        tokenTasks[activity.id] = Task { [weak self] in
            for await token in activity.pushTokenUpdates {
                guard let self, !Task.isCancelled else { return }
                self.onUpdateToken?(kind, identifier, Self.hex(token))
            }
        }
    }

    private static func hex(_ data: Data) -> String { data.map { String(format: "%02x", $0) }.joined() }

    /// Stable, Getui-compatible ID derived from business coordinates. The server
    /// derives the same value as hex(SHA256(kind + ":" + identifier)).
    static func routeID(kind: String, identifier: String) -> String? {
        guard ["call", "meeting"].contains(kind),
              identifier.range(of: "^[A-Za-z0-9._-]{1,128}\\z", options: .regularExpression) != nil else { return nil }
        let digest = SHA256.hash(data: Data("\(kind):\(identifier)".utf8))
        return "la-" + digest.map { String(format: "%02x", $0) }.joined()
    }
}
