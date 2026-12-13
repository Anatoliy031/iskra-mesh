import Foundation

// macOS smoke test of the actual JavaScriptCore worker. There is deliberately
// no WKWebView, UIApplication, radio, or timer loop. All keys are test fixtures.
@main
struct WorkerSmokeTest {
    private static let code = "I1-0123-4567-89AB-CDEF-GHJK-MNPQ-C7VW"
    private static let wire = "IM1.AAECAwQFBgcICQoLDA0OD5f7KfuM1ip-h1_SbUJ7ITRd4LQp8RZSNshQqP19Xw"
    private static let web = URL(fileURLWithPath: FileManager.default.currentDirectoryPath)
        .appendingPathComponent("web", isDirectory: true)

    private static func checkpoint(side: Int?) throws -> String {
        var state: [String: Any] = [
            "chat": NSNull(), "mesh": ["queue": [], "seen": [String: Int](), "relay": side == nil] as [String: Any]
        ]
        if let side = side {
            let item: [String: Any] = [
                "wire": wire, "out": true, "text": "Тест 🔒", "id": "AAECAwQFBgcICQoLDA0ODw",
                "at": Int(Date().timeIntervalSince1970 * 1000)
            ]
            state["chat"] = ["code": code, "side": side, "messages": side == 0 ? [item] : []] as [String: Any]
        }
        return try String(decoding: JSONSerialization.data(withJSONObject: state), as: UTF8.self)
    }

    private static func meet(_ left: inout String, _ right: inout String) throws {
        var saved = [left, right]
        let nodes = try saved.map { try ProtocolVM(snapshot: $0, resources: web) }
        var events: [(Int, String, String)] = [(0,"tick",""), (1,"tick",""), (0,"up",""), (1,"up","")]
        var count = 0
        while !events.isEmpty {
            count += 1
            precondition(count < 300)
            let (index, type, data) = events.removeFirst()
            let reply = try nodes[index].step(type, "ble:test", data)
            if let state = reply.snapshot { saved[index] = state }
            for frame in reply.frames {
                precondition(frame.count == 2 && frame[0] == "ble:test")
                events.append((1-index,"data",frame[1]))
            }
        }
        left = saved[0]
        right = saved[1]
    }

    static func main() throws {
        var sender = try checkpoint(side: 0)
        var carrier = try checkpoint(side: nil)
        var recipient = try checkpoint(side: 1)
        try meet(&sender, &carrier)
        precondition(!carrier.contains("Тест") && carrier.contains(wire))
        try meet(&carrier, &recipient)
        precondition(recipient.contains("Тест 🔒"))
        try meet(&carrier, &sender)
        precondition(sender.contains("\"done\":true"))
        print("PASS JavaScriptCore encrypted text, relay restart, receipt")
    }
}
