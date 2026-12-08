import Compression
import Foundation

enum NuwaxDiagnosticArchive {
    private static let maximumBytes = 8 * 1024 * 1024
    private static let entryName = Data("nuwax-diagnostics.log".utf8)
    private static let crcTable: [UInt32] = (0..<256).map { byte in
        var value = UInt32(byte)
        for _ in 0..<8 {
            value = (value >> 1) ^ (value & 1 == 0 ? 0 : 0xedb88320)
        }
        return value
    }

    static func prepare(names: [String], documents: URL) throws -> URL {
        let pattern = #"^(runtime|crash)-[0-9]{13}-[A-Za-z0-9_-]{1,96}\.log\z"#
        guard (1...34).contains(names.count), Set(names).count == names.count,
              names.allSatisfy({ $0.range(of: pattern, options: .regularExpression) != nil }) else {
            throw CocoaError(.fileReadInvalidFileName)
        }

        let directory = documents.appendingPathComponent("nuwax-diagnostics", isDirectory: true)
        let ordered = names.sorted { $0.split(separator: "-")[1] < $1.split(separator: "-")[1] }
        var merged = Data()
        var remaining = maximumBytes
        for name in ordered {
            let file = directory.appendingPathComponent(name, isDirectory: false)
            let values = try file.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey])
            guard values.isRegularFile == true, values.isSymbolicLink != true,
                  let size = values.fileSize, size > 0, size <= remaining else {
                throw CocoaError(.fileReadCorruptFile)
            }
            let data = try Data(contentsOf: file, options: [.mappedIfSafe])
            guard !data.isEmpty, data.count <= remaining else { throw CocoaError(.fileReadCorruptFile) }
            remaining -= data.count
            merged.append(Data("===== \(name) =====\n".utf8))
            merged.append(data)
            merged.append(contentsOf: [10, 10])
        }

        let manager = FileManager.default
        let staging = manager.temporaryDirectory.appendingPathComponent("nuwax-diagnostics-export", isDirectory: true)
        if manager.fileExists(atPath: staging.path) { try manager.removeItem(at: staging) }
        try manager.createDirectory(at: staging, withIntermediateDirectories: true)
        let stamp = Int64(Date().timeIntervalSince1970 * 1_000)
        let archive = staging.appendingPathComponent("nuwax-diagnostics-\(stamp).zip")
        do {
            try zip(merged).write(to: archive, options: .atomic)
            return archive
        } catch {
            try? manager.removeItem(at: staging)
            throw error
        }
    }

    private static func zip(_ bytes: Data) -> Data {
        var compressed = Data(count: bytes.count)
        // Apple Compression emits raw DEFLATE, which is the payload format of ZIP entry method 8.
        let count = compressed.withUnsafeMutableBytes { destination in
            bytes.withUnsafeBytes { source in
                compression_encode_buffer(destination.bindMemory(to: UInt8.self).baseAddress!, destination.count,
                                          source.bindMemory(to: UInt8.self).baseAddress!, source.count, nil, COMPRESSION_ZLIB)
            }
        }
        let method: UInt16 = count > 0 && count < bytes.count ? 8 : 0
        let payload = method == 8 ? compressed.prefix(count) : bytes
        let crc = ~bytes.reduce(UInt32.max) { crc, byte in
            (crc >> 8) ^ crcTable[Int((crc ^ UInt32(byte)) & 0xff)]
        }
        let nameLength = UInt16(entryName.count)
        let compressedSize = UInt32(payload.count)
        let originalSize = UInt32(bytes.count)
        let dosDate: UInt16 = 0x0021

        var output = Data()
        output.appendLE(UInt32(0x04034b50)) // Local file header.
        for field: UInt16 in [20, 0, method, 0, dosDate] { output.appendLE(field) }
        for field in [crc, compressedSize, originalSize] { output.appendLE(field) }
        output.appendLE(nameLength)
        output.appendLE(UInt16(0))
        output.append(entryName)
        output.append(payload)

        let centralOffset = UInt32(output.count)
        output.appendLE(UInt32(0x02014b50)) // Central directory entry.
        for field: UInt16 in [20, 20, 0, method, 0, dosDate] { output.appendLE(field) }
        for field in [crc, compressedSize, originalSize] { output.appendLE(field) }
        for field: UInt16 in [nameLength, 0, 0, 0, 0] { output.appendLE(field) }
        output.appendLE(UInt32(0)) // External attributes.
        output.appendLE(UInt32(0)) // Local header offset.
        output.append(entryName)

        let centralSize = UInt32(output.count) - centralOffset
        output.appendLE(UInt32(0x06054b50)) // End of central directory.
        for field: UInt16 in [0, 0, 1, 1] { output.appendLE(field) }
        output.appendLE(centralSize)
        output.appendLE(centralOffset)
        output.appendLE(UInt16(0))
        return output
    }
}

private extension Data {
    mutating func appendLE<T: FixedWidthInteger>(_ value: T) {
        var littleEndian = value.littleEndian
        Swift.withUnsafeBytes(of: &littleEndian) { append(contentsOf: $0) }
    }
}
