import UIKit

public final class NuwaxDiagnosticLogExporter: NSObject, UIDocumentPickerDelegate {
    private static let shared = NuwaxDiagnosticLogExporter()
    private var completion: ((String) -> Void)?

    public static func export(_ selection: String, _ callback: @escaping (String) -> Void) {
        DispatchQueue.main.async {
            let exporter = shared
            guard exporter.completion == nil,
                  let names = try? JSONDecoder().decode([String].self, from: Data(selection.utf8)),
                  !names.isEmpty,
                  let documents = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first,
                  let window = UIApplication.shared.connectedScenes
                    .compactMap({ $0 as? UIWindowScene })
                    .first(where: { $0.activationState == .foregroundActive })?.keyWindow,
                  var presenter = window.rootViewController else {
                callback("failed")
                return
            }

            let directory = documents.appendingPathComponent("nuwax-diagnostics", isDirectory: true)
            let files = names.map { directory.appendingPathComponent($0, isDirectory: false) }
            guard zip(names, files).allSatisfy({ name, file in
                name == file.lastPathComponent && file.pathExtension == "log" &&
                    file.deletingLastPathComponent().path == directory.path &&
                    FileManager.default.isReadableFile(atPath: file.path)
            }) else {
                callback("failed")
                return
            }

            while let presented = presenter.presentedViewController {
                presenter = presented
            }
            guard presenter.viewIfLoaded?.window != nil, !presenter.isBeingDismissed else {
                callback("failed")
                return
            }
            let picker = UIDocumentPickerViewController(forExporting: files, asCopy: true)
            picker.shouldShowFileExtensions = true
            picker.delegate = exporter
            exporter.completion = callback
            presenter.present(picker, animated: true)
        }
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
        callback?(result)
    }
}
