import Foundation
import Darwin

public final class NuwaxDiagnosticMemory: NSObject {
    public static func snapshot() -> String {
        var info = task_vm_info_data_t()
        var count = mach_msg_type_number_t(MemoryLayout<task_vm_info_data_t>.size / MemoryLayout<integer_t>.size)
        let capacity = Int(count)
        let result = withUnsafeMutablePointer(to: &info) { pointer in
            pointer.withMemoryRebound(to: integer_t.self, capacity: capacity) {
                task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), $0, &count)
            }
        }
        guard result == KERN_SUCCESS else { return "" }
        return "footprint_kb=\(info.phys_footprint / 1024) rss_kb=\(info.resident_size / 1024)"
    }
}
