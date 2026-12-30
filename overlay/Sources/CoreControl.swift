import Foundation

/// A control request in words, for the approval card, the task panel and the assistant's answer.
/// app/src/main/control/actions.ts has the same rules (describeAction, stepLines).
enum ControlText {
    static let maxSteps = 10
    /// The user approves a list only if they see all of it, so a step that doesn't fit has to go on its own.
    static let maxLine = 110
    /// What a list may hold: actions the user would approve on their own card.
    private static let stepActions: Set<String> = ["click", "type", "key", "scroll", "drag", "open_app", "focus_app", "open_url"]

    struct Problem: Error { let message: String }

    /// `on`: the element or point acted on; `app`: "" leaves the app out; `full`: typed text isn't shortened.
    static func describe(_ action: String, _ r: [String: Any], on: String, app: String, full: Bool = false) -> String {
        let inApp = app.isEmpty ? "" : " in \(app)"
        func num(_ k: String) -> Int { (r[k] as? NSNumber)?.intValue ?? 0 }
        switch action {
        case "click":
            let click = (r["button"] as? String) == "right" ? "right-click" : ((r["count"] as? Int ?? 1) >= 2 ? "double-click" : "click")
            return "\(click) \(on)\(inApp)"
        case "type":
            let t = r["text"] as? String ?? ""
            return "type \"\(t.count > 60 && !full ? String(t.prefix(60)) + "…" : t)\"\(r["element"] != nil ? " into \(on)" : "")\(inApp)"
        case "key": return "press \(r["keys"] as? String ?? "")\(inApp)"
        case "scroll": return "scroll\(inApp)"
        case "drag": return "drag from (\(num("x1")), \(num("y1"))) to (\(num("x2")), \(num("y2")))\(inApp)"
        case "open_app": return "open \(r["name"] as? String ?? "an app")"
        case "focus_app": return "switch to \(r["name"] as? String ?? "an app")"
        case "open_url": return "open \(r["url"] as? String ?? "a link")"
        default: return action
        }
    }

    /// The lines the approval card shows for a list of steps, or why the list can't run.
    static func stepLines(_ steps: [[String: Any]], label: (Int) -> String?) -> Result<[String], Problem> {
        guard (1...maxSteps).contains(steps.count) else { return .failure(Problem(message: "Give 1 to \(maxSteps) steps.")) }
        var lines: [String] = []
        for (i, s) in steps.enumerated() {
            let action = s["action"] as? String ?? ""
            guard stepActions.contains(action) else {
                return .failure(Problem(message: "Step \(i + 1): \"\(action)\" can't be part of a list. Nothing was done."))
            }
            var on = ""
            if let x = s["x"] as? NSNumber, let y = s["y"] as? NSNumber { on = "(\(x.intValue), \(y.intValue))" }
            if let id = (s["element"] as? NSNumber)?.intValue {
                guard let l = label(id) else {
                    return .failure(Problem(message: "Step \(i + 1): there's no element \(id); call ui_elements again. Nothing was done."))
                }
                on = l
            }
            let what = describe(action, s, on: on, app: s["app"] as? String ?? "", full: true)
            let line = "\(i + 1). \(what.prefix(1).uppercased())\(what.dropFirst())"
                .replacingOccurrences(of: "\r\n", with: "⏎").replacingOccurrences(of: "\n", with: "⏎").replacingOccurrences(of: "\t", with: "⇥")
            guard line.count <= maxLine else {
                return .failure(Problem(message: "Step \(i + 1) is too long to show the user in a list; do it on its own. Nothing was done."))
            }
            lines.append(line)
        }
        return .success(lines)
    }
}
