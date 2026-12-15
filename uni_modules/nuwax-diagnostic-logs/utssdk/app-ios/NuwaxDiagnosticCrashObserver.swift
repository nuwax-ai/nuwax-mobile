import Foundation
import MetricKit

@available(iOS 15.0, *)
public final class NuwaxDiagnosticCrashObserver: NSObject, MXMetricManagerSubscriber {
    private static let shared = NuwaxDiagnosticCrashObserver()
    private var receive: ((NSNumber, String, String) -> Void)?

    public static func start(_ callback: @escaping (NSNumber, String, String) -> Void) {
        DispatchQueue.main.async {
            let observer = shared
            let wasWatching = observer.receive != nil
            observer.receive = callback
            guard !wasWatching else { return }
            let manager = MXMetricManager.shared
            manager.add(observer)
            DispatchQueue.global(qos: .utility).async {
                let pending = MXMetricManager.shared.pastDiagnosticPayloads
                if !pending.isEmpty { observer.didReceive(pending) }
            }
        }
    }

    public static func stop() {
        DispatchQueue.main.async {
            let observer = shared
            guard observer.receive != nil else { return }
            MXMetricManager.shared.remove(observer)
            observer.receive = nil
        }
    }

    private static func formatStack(_ data: Data) -> String {
        guard let root = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let callStacks = root["callStacks"] as? [[String: Any]], !callStacks.isEmpty else {
            return String(decoding: data.prefix(96 * 1024), as: UTF8.self)
        }
        var lines = ["[native_stack]"]
        let threads = callStacks.enumerated().sorted {
            let firstAttributed = ($0.element["threadAttributed"] as? Bool) == true
            let secondAttributed = ($1.element["threadAttributed"] as? Bool) == true
            return firstAttributed == secondAttributed ? $0.offset < $1.offset : firstAttributed
        }
        for (index, thread) in threads {
            guard lines.count < 400 else { break }
            guard let frames = thread["callStackRootFrames"] as? [[String: Any]] else { continue }
            let attributed = (thread["threadAttributed"] as? Bool) == true ? " (attributed)" : ""
            lines.append("Thread \(index)\(attributed)")
            appendFrames(frames, to: &lines)
        }
        if lines.count == 400 { lines.append("[native_stack_truncated]") }
        return lines.joined(separator: "\n")
    }

    private static func appendFrames(_ frames: [[String: Any]], to lines: inout [String]) {
        for frame in frames {
            guard lines.count < 400 else { return }
            let image = frame["binaryName"] as? String ?? "unknown"
            let offset = (frame["offsetIntoBinaryTextSegment"] as? UInt64).map { "0x" + String($0, radix: 16) } ?? "unknown"
            let address = (frame["address"] as? UInt64).map { "0x" + String($0, radix: 16) } ?? "unknown"
            let uuid = frame["binaryUUID"] as? String ?? "unknown"
            lines.append("  \(image) offset=\(offset) address=\(address) uuid=\(uuid)")
            if let children = frame["subFrames"] as? [[String: Any]] { appendFrames(children, to: &lines) }
        }
    }

    public func didReceive(_ payloads: [MXDiagnosticPayload]) {
        for payload in payloads {
            let time = (payload.timeStampEnd.timeIntervalSince1970 * 1000).rounded()
            for (index, crash) in (payload.crashDiagnostics ?? []).enumerated() {
                let data = crash.callStackTree.jsonRepresentation()
                let stack = Self.formatStack(data)
                let details = "source=MetricKit signal=\(crash.signal?.stringValue ?? "unknown")\n" +
                    "exception_type=\(crash.exceptionType?.stringValue ?? "unknown")\n" +
                    "exception_code=\(crash.exceptionCode?.stringValue ?? "unknown")\n" +
                    "crash_build=\(crash.metaData.applicationBuildVersion) crash_os=\(crash.metaData.osVersion) crash_model=\(crash.metaData.deviceType)\n" +
                    stack
                DispatchQueue.main.async { [weak self] in
                    self?.receive?(NSNumber(value: time), "metrickit-\(index)", details)
                }
            }
        }
    }
}
