// Run with swiftc alongside NuwaxVoipCallPolicy.swift on macOS.
import Foundation

@main
struct PeerHangupCheck {
    static func main() {
        typealias Policy = NuwaxVoipCallPolicy
        let topic = "nuwax.voip.hangup.v1"
        let data = Data("call-1".utf8)
        precondition(Policy.hangupData(action: "end", state: "active", callID: "call-1") == data)
        precondition(Policy.isPeerHangup(data, topic: topic, callID: "call-1", fromPeer: true))
        precondition(!Policy.isPeerHangup(data, topic: topic, callID: "call-2", fromPeer: true))
        precondition(!Policy.isPeerHangup(data, topic: topic, callID: "call-1", fromPeer: false))
        precondition(!Policy.isPeerHangup(data, topic: Policy.readyTopic, callID: "call-1", fromPeer: true))
        precondition(!Policy.isPeerHangup(Data(), topic: topic, callID: "", fromPeer: true))
        for action in ["reject", "cancel", "busy", "ready"] {
            precondition(Policy.hangupData(action: action, state: "active", callID: "call-1") == nil)
        }
        precondition(Policy.hangupData(action: "end", state: "ringing", callID: "call-1") == nil)
        precondition(!Policy.shouldFinishRemoteLeft(everHadRemote: true, remoteCount: 0, reconnecting: true, graceElapsed: true))
        precondition(!Policy.shouldFinishRemoteLeft(everHadRemote: true, remoteCount: 1, reconnecting: false, graceElapsed: true))
        precondition(!Policy.shouldFinishRemoteLeft(everHadRemote: true, remoteCount: 0, reconnecting: false, graceElapsed: false))
        precondition(Policy.shouldFinishRemoteLeft(everHadRemote: true, remoteCount: 0, reconnecting: false, graceElapsed: true))
    }
}
