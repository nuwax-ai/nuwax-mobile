import UIKit

public final class NuwaxDiagnosticLogExporter: NSObject, UIDocumentPickerDelegate {
    private static let shared = NuwaxDiagnosticLogExporter()
    // Preparation and cleanup share a staging directory.
    private static let archiveQueue = DispatchQueue(label: "com.nuwax.diagnostics.export", qos: .utility)
    private var completion: ((String) -> Void)?
    private var stagedArchive: URL?

    public static func export(_ selection: String, _ callback: @escaping (String) -> Void) {
        DispatchQueue.main.async {
            let exporter = shared
            guard exporter.completion == nil,
                  let names = try? JSONDecoder().decode([String].self, from: Data(selection.utf8)),
                  !names.isEmpty else {
                callback("failed")
                return
            }
            exporter.completion = callback
            archiveQueue.async {
                let archive = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first.flatMap {
                    try? NuwaxDiagnosticArchive.prepare(names: names, documents: $0)
                }
                DispatchQueue.main.async { shared.presentArchive(archive) }
            }
        }
    }

    private func presentArchive(_ archive: URL?) {
        stagedArchive = archive
        guard let archive,
              let window = UIApplication.shared.connectedScenes
                .compactMap({ $0 as? UIWindowScene })
                .first(where: { $0.activationState == .foregroundActive })?.keyWindow,
              var presenter = window.rootViewController else {
            finish("failed")
            return
        }
        while let presented = presenter.presentedViewController { presenter = presented }
        guard presenter.viewIfLoaded?.window != nil, !presenter.isBeingDismissed else {
            finish("failed")
            return
        }
        let picker = UIDocumentPickerViewController(forExporting: [archive], asCopy: true)
        picker.shouldShowFileExtensions = true
        picker.delegate = self
        presenter.present(picker, animated: true)
    }

    public func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        finish(urls.isEmpty ? "failed" : "saved")
    }

    public func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
        finish("cancelled")
    }

    private func finish(_ result: String) {
        let callback = completion
        completion = nil
        if let archive = stagedArchive {
            Self.archiveQueue.async {
                try? FileManager.default.removeItem(at: archive.deletingLastPathComponent())
            }
            stagedArchive = nil
        }
        callback?(result)
    }
}
