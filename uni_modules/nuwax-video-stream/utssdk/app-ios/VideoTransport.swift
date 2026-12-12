import Foundation
import Network

private final class RangeReader: NSObject, URLSessionDataDelegate {
    private final class Read {
        let limit: Int
        let done: (NSNumber, String, Data) -> Void
        var bytes = Data()
        init(_ limit: Int, _ done: @escaping (NSNumber, String, Data) -> Void) {
            self.limit = limit
            self.done = done
        }
    }
    static let shared = RangeReader()
    private let lock = NSLock()
    private var tasks = [Int: Read]()
    private lazy var session: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.urlCache = nil
        config.httpCookieStorage = nil
        config.timeoutIntervalForResource = 30
        return URLSession(configuration: config, delegate: self, delegateQueue: nil)
    }()

    func read(_ url: String, _ range: String, _ limit: Int, _ done: @escaping (NSNumber, String, Data) -> Void) {
        guard let address = URL(string: url), (1...524288).contains(limit) else { done(0, "", Data()); return }
        var req = URLRequest(url: address)
        req.setValue(range, forHTTPHeaderField: "Range")
        req.setValue("identity", forHTTPHeaderField: "Accept-Encoding")
        let task = session.dataTask(with: req)
        lock.lock()
        tasks[task.taskIdentifier] = Read(limit, done)
        lock.unlock()
        task.resume()
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
                    completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
        guard (response as? HTTPURLResponse)?.statusCode == 206 else { completionHandler(.cancel); return }
        completionHandler(.allow)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        lock.lock()
        defer { lock.unlock() }
        guard let read = tasks[dataTask.taskIdentifier], data.count <= read.limit - read.bytes.count else {
            dataTask.cancel()
            return
        }
        read.bytes.append(data)
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        lock.lock()
        let read = tasks.removeValue(forKey: task.taskIdentifier)
        lock.unlock()
        guard let read = read else { return }
        let response = task.response as? HTTPURLResponse
        let status = NSNumber(value: response?.statusCode ?? 0)
        let range = response?.value(forHTTPHeaderField: "Content-Range") ?? ""
        let bytes = error == nil ? read.bytes : Data()
        DispatchQueue.main.async { read.done(status, range, bytes) }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        var next = request
        next.setValue(task.originalRequest?.value(forHTTPHeaderField: "Range"), forHTTPHeaderField: "Range")
        completionHandler(next)
    }
}

public final class VideoTransport: NSObject {
    private static let queue = DispatchQueue(label: "com.nuwax.video-stream")
    private static var listeners = [String: NWListener]()
    private static var clients = [String: NWConnection]()

    public static func start(_ ready: @escaping (String) -> Void, _ request: @escaping (String, String) -> Void) {
        queue.async {
            let params = NWParameters.tcp
            params.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: .any)
            guard let listener = try? NWListener(using: params) else {
                DispatchQueue.main.async { ready("") }
                return
            }
            let token = UUID().uuidString
            var root = ""
            listener.stateUpdateHandler = { state in
                switch state {
                case .ready:
                    guard let port = listener.port else { listener.cancel(); return }
                    root = "http://127.0.0.1:\(port.rawValue)/\(token)"
                    listeners[root] = listener
                    let url = root
                    DispatchQueue.main.async { ready(url) }
                case .failed, .cancelled:
                    listener.stateUpdateHandler = nil
                    if root.isEmpty { DispatchQueue.main.async { ready("") } }
                    else { stop(root) }
                default: break
                }
            }
            listener.newConnectionHandler = { connection in
                guard clients.count < 12, !root.isEmpty else { connection.cancel(); return }
                let id = root + "/" + UUID().uuidString
                clients[id] = connection
                connection.start(queue: queue)
                var head = Data()
                let timeout = DispatchWorkItem { close(id) }
                queue.asyncAfter(deadline: .now() + 10, execute: timeout)
                func receive() {
                    connection.receive(minimumIncompleteLength: 1, maximumLength: 8192 - head.count) { bytes, _, complete, error in
                        if let bytes = bytes { head.append(bytes) }
                        if let text = String(data: head, encoding: .ascii), text.contains("\r\n\r\n") {
                            timeout.cancel()
                            DispatchQueue.main.async { request(id, text) }
                        } else if error != nil || complete || head.count >= 8192 { close(id) }
                        else { receive() }
                    }
                }
                receive()
            }
            listener.start(queue: queue)
        }
    }
    private static func close(_ id: String) { clients.removeValue(forKey: id)?.cancel() }
    public static func end(_ id: String) { queue.async { close(id) } }
    public static func stop(_ root: String) {
        queue.async {
            listeners.removeValue(forKey: root)?.cancel()
            for id in clients.keys.filter({ $0.hasPrefix(root + "/") }) { close(id) }
        }
    }
    public static func write(_ id: String, _ data: Data, _ done: @escaping (Bool) -> Void) {
        queue.async {
            guard let client = clients[id] else { DispatchQueue.main.async { done(false) }; return }
            let timeout = DispatchWorkItem { close(id) }
            queue.asyncAfter(deadline: .now() + 30, execute: timeout)
            client.send(content: data, completion: .contentProcessed { error in
                timeout.cancel()
                if error != nil { close(id) }
                DispatchQueue.main.async { done(error == nil) }
            })
        }
    }
    public static func read(_ url: String, _ range: String, _ limit: NSNumber, _ done: @escaping (NSNumber, String, Data) -> Void) {
        RangeReader.shared.read(url, range, limit.intValue, done)
    }
}
