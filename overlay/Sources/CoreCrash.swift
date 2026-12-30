import Foundation

/// Which crash reports are worth telling the user about.
enum CrashReport {
    /// False for macOS's own processes and for ExcUserFault reports (the app carried on). An .ips file is one line of
    /// JSON, then the report as JSON. Apple's `is_first_party` flag is no help: it's also set for Homebrew programs.
    static func isUsersApp(_ fileName: String, _ report: Data) -> Bool {
        if fileName.contains("ExcUserFault_") { return false }
        let parts = report.split(separator: 0x0A, maxSplits: 1).map { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
        let ids = [parts.first??["bundleID"], parts.last??["codeSigningID"]].compactMap { $0 as? String }
        let path = parts.last??["procPath"] as? String ?? ""
        return !ids.contains { $0.hasPrefix("com.apple.") } && !path.hasPrefix("/System/") && !path.hasPrefix("/usr/libexec/")
    }
}
