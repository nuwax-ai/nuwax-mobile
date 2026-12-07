import Foundation

/// APNs sandbox registration for the explicitly enabled test host only.
/// The start/update tokens stay in memory and are never persisted or logged.
@available(iOS 16.1, *)
@MainActor final class NuwaxCallActivityTestRoute {
    typealias Request = (_ body: [String: Any]) async throws -> [String: Any]
    private let controller = NuwaxCallActivityController()
    private var request: Request
    private let registrationId: String
    private var cid = ""
    private var startToken = ""
    private var nonce = ""
    private var confirmed = false
    private var stopped = false
    private var pending: [String: String] = [:]
    private var bindTask: Task<Void, Never>?

    init(registrationId: String, request: @escaping Request) {
        self.registrationId = registrationId
        self.request = request
        controller.observe(onStartToken: { [weak self] token in
            guard let self, !self.stopped else { return }
            self.startToken = token
            self.refresh()
        }, onUpdateToken: { [weak self] kind, identifier, token in
            guard let self, !self.stopped, kind == "meeting" else { return }
            self.pending[identifier] = token
            self.flushUpdates()
        })
    }

    func refresh() {
        guard !stopped, let current = NuwaxVoipGetui.clientId(), NuwaxVoipApnsDevice.validCid(current) else { return }
        if cid != current { cid = current; nonce = ""; confirmed = false }
        guard !startToken.isEmpty else { return }
        sendBind(nonce.isEmpty ? "bind" : "confirm")
    }

    func updateRequest(_ request: @escaping Request) { self.request = request }

    func proof(cid: String, registrationId: String, nonce: String) -> Bool {
        guard !stopped, self.cid == cid, self.registrationId == registrationId,
              nonce.range(of: "^[0-9a-f]{48}\\z", options: .regularExpression) != nil else { return false }
        self.nonce = nonce
        refresh()
        return true
    }

    private func body(_ action: String) -> [String: Any] {
        ["meetingAction": action, "platform": "ios", "cid": cid, "registrationId": registrationId,
         "environment": "development", "activityVersion": 2]
    }

    private func sendBind(_ action: String) {
        guard bindTask == nil else { return }
        var fields = body(action)
        fields["activityStartToken"] = startToken
        if action == "confirm" { fields["nonce"] = nonce }
        let routeCID = cid
        bindTask = Task { [weak self] in
            guard let self else { return }
            let result = try? await self.request(fields)
            self.bindTask = nil
            if self.stopped, result?["registered"] as? Bool == true {
                var revoke = fields
                revoke["meetingAction"] = "unbind"
                revoke.removeValue(forKey: "activityStartToken")
                _ = try? await self.request(revoke)
                return
            }
            guard !self.stopped, self.cid == routeCID else { return }
            if result?["registered"] as? Bool == true {
                self.confirmed = true
                self.nonce = ""
                self.flushUpdates()
            } else if action == "bind", !self.nonce.isEmpty {
                // The challenge can arrive while the bind HTTP response is in flight.
                self.sendBind("confirm")
            } else if action == "confirm", result == nil {
                self.nonce = "" // expired or unavailable; obtain a fresh challenge on refresh
            }
        }
    }

    private func flushUpdates() {
        guard !stopped, confirmed else { return }
        for (identifier, token) in pending {
            var fields = body("activity-update")
            fields["inviteId"] = identifier
            fields["activityToken"] = token
            Task { [weak self] in
                guard let self else { return }
                let result = try? await self.request(fields)
                if !self.stopped, result?["registered"] as? Bool == true, self.pending[identifier] == token {
                    self.pending.removeValue(forKey: identifier)
                }
            }
        }
    }

    /// Capture the old authenticated request before the bridge clears its session.
    func stop() -> Task<Bool, Never>? {
        guard !stopped else { return nil }
        stopped = true
        bindTask?.cancel(); bindTask = nil
        let fields = body("unbind"), hasCID = !cid.isEmpty
        startToken = ""; nonce = ""; pending.removeAll()
        controller.stopObserving()
        Task { await controller.endAll() }
        guard hasCID else { return nil }
        return Task { [request] in (try? await request(fields)) != nil }
    }
}
