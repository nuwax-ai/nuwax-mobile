import Foundation
import MetricKit

@available(iOS 15.0, *)
public final class NuwaxDiagnosticCrashObserver: NSObject, MXMetricManagerSubscriber {
    private static let shared = NuwaxDiagnosticCrashObserver()
    private var receive: ((NSNumber, String, String) -> Void)?

    public static func start(_ callback: @escaping (NSNumber, String, String) -> Void) {
        let observer = shared
        let wasWatching = observer.receive != nil
        observer.receive = callback
        if !wasWatching {
            MXMetricManager.shared.add(observer)
        }
    }

    public static func stop() {
        let observer = shared
        if observer.receive != nil {
            MXMetricManager.shared.remove(observer)
            observer.receive = nil
        }
    }

    public func didReceive(_ payloads: [MXDiagnosticPayload]) {
        for payload in payloads {
            let time = (payload.timeStampEnd.timeIntervalSince1970 * 1000).rounded()
            for (index, crash) in (payload.crashDiagnostics ?? []).enumerated() {
                let data = crash.callStackTree.jsonRepresentation()
                let stack = String(decoding: data.prefix(96 * 1024), as: UTF8.self)
                let details = "source=MetricKit signal=\(crash.signal?.stringValue ?? "unknown")\n" +
                    "exception_type=\(crash.exceptionType?.stringValue ?? "unknown")\n" +
                    "crash_build=\(crash.metaData.applicationBuildVersion) crash_os=\(crash.metaData.osVersion) crash_model=\(crash.metaData.deviceType)\n" +
                    stack
                DispatchQueue.main.async { [weak self] in
                    self?.receive?(NSNumber(value: time), "metrickit-\(index)", details)
                }
            }
        }
    }
}
