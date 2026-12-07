import ActivityKit
import Foundation

/// This type must be compiled into both the app and the widget extension.
@available(iOS 16.1, *)
struct NuwaxCallActivityAttributes: ActivityAttributes {
    struct ContentState: Codable, Hashable {
        /// `ringing`, `connecting`, `active`, or `ended`.
        let state: String
        let title: String
        let subtitle: String
        /// Unix timestamp in seconds; zero means no running timer.
        let startedAt: Double
    }

    /// Opaque business identifier; never put credentials in ActivityKit payloads.
    let identifier: String
    /// `call` or `meeting`.
    let kind: String
}
