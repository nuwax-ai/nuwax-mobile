import ActivityKit
import SwiftUI
import WidgetKit

@available(iOSApplicationExtension 16.1, *)
private func activityURL(_ attributes: NuwaxCallActivityAttributes) -> URL? {
    guard attributes.kind == "meeting",
          attributes.identifier.range(of: "^mc-[0-9a-f]{32}\\z", options: .regularExpression) != nil else { return nil }
    var url = URLComponents()
    url.scheme = "nuwax"
    url.host = "activity"
    url.queryItems = [URLQueryItem(name: "kind", value: attributes.kind),
                      URLQueryItem(name: "id", value: attributes.identifier)]
    return url.url
}

@available(iOSApplicationExtension 16.1, *)
private func activitySubtitle(_ context: ActivityViewContext<NuwaxCallActivityAttributes>) -> String {
    if #available(iOS 16.2, *), context.isStale { return "邀请已过期" }
    return context.state.subtitle
}

@available(iOSApplicationExtension 16.1, *)
struct NuwaxCallActivityWidget: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: NuwaxCallActivityAttributes.self) { context in
            HStack(spacing: 12) {
                Image(systemName: context.attributes.kind == "meeting" ? "person.2.wave.2.fill" : "phone.fill")
                    .font(.title2)
                VStack(alignment: .leading, spacing: 4) {
                    Text(context.state.title).font(.headline).lineLimit(1)
                    Text(activitySubtitle(context)).font(.subheadline).lineLimit(1)
                    if context.state.state == "active", context.state.startedAt > 0 {
                        Text(Date(timeIntervalSince1970: context.state.startedAt), style: .timer)
                            .font(.caption.monospacedDigit())
                    }
                }
                Spacer(minLength: 0)
            }
            .padding()
            .activityBackgroundTint(Color.black.opacity(0.82))
            .activitySystemActionForegroundColor(.white)
            .widgetURL(activityURL(context.attributes))
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    Image(systemName: context.attributes.kind == "meeting" ? "person.2.wave.2.fill" : "phone.fill")
                }
                DynamicIslandExpandedRegion(.center) {
                    Text(context.state.title).lineLimit(1)
                }
                DynamicIslandExpandedRegion(.bottom) {
                    Text(activitySubtitle(context)).lineLimit(1)
                }
            } compactLeading: {
                Image(systemName: context.attributes.kind == "meeting" ? "person.2.fill" : "phone.fill")
            } compactTrailing: {
                if context.state.state == "active", context.state.startedAt > 0 {
                    Text(Date(timeIntervalSince1970: context.state.startedAt), style: .timer)
                        .monospacedDigit()
                } else {
                    Image(systemName: "waveform")
                }
            } minimal: {
                Image(systemName: context.attributes.kind == "meeting" ? "person.2.fill" : "phone.fill")
            }
            .widgetURL(activityURL(context.attributes))
        }
    }
}

@main
struct NuwaxCallActivityBundle: WidgetBundle {
    @WidgetBundleBuilder
    var body: some Widget {
        if #available(iOSApplicationExtension 16.1, *) {
            NuwaxCallActivityWidget()
        }
    }
}
