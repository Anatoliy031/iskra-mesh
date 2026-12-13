import Foundation
import JavaScriptCore
import Security

// No WKWebView or DOM in this VM. CoreBluetooth's callbacks and all VM calls
// are serialized on the main queue. A wake event can run an exchange even if
// iOS has not connected any scene. No polling, background audio or keepalive.
final class ProtocolVM {
    enum Failure: Error { case unavailable, script, entropy }
    struct Output: Decodable {
        let frames: [[String]]
        let snapshot: String?
    }
    private let context: JSContext
    private var failed = false

    init(snapshot: String, resources: URL? = nil) throws {
        guard let context = JSContext() else { throw Failure.unavailable }
        self.context = context
        context.exceptionHandler = { [weak self] _, _ in self?.failed = true }
        guard let webRoot = resources ?? Bundle.main.url(forResource: "index", withExtension: "html",
                                                        subdirectory: "web")?.deletingLastPathComponent()
            else { throw Failure.unavailable }
        for file in ["runtime.js", "vendor/nacl.js", "protocol.js", "mesh.js", "worker.js"] {
            let url = webRoot.appendingPathComponent(file)
            context.evaluateScript(try String(contentsOf: url, encoding: .utf8), withSourceURL: url)
            guard !failed else { throw Failure.script }
        }
        guard let boot = context.objectForKeyedSubscript("iskraBoot"), !boot.isUndefined
            else { throw Failure.script }
        guard boot.call(withArguments: [snapshot])?.toString() == "ready", !failed
            else { throw Failure.script }
    }

    func step(_ type: String, _ peer: String, _ data: String) throws -> Output {
        var entropy = [UInt8](repeating: 0, count: 32)
        let status = entropy.withUnsafeMutableBytes { raw -> OSStatus in
            guard let start = raw.baseAddress else { return errSecParam }
            return SecRandomCopyBytes(kSecRandomDefault, raw.count, start)
        }
        guard status == errSecSuccess else { throw Failure.entropy }
        let hex = entropy.map { String(format: "%02x", $0) }.joined()
        // The text submitted by a peer is an argument, never JavaScript source.
        guard let step = context.objectForKeyedSubscript("iskraStep"), !step.isUndefined,
              let reply = step.call(withArguments: [type, peer, data, hex]),
              !failed, reply.isString, let json = reply.toString() else { throw Failure.script }
        return try JSONDecoder().decode(Output.self, from: Data(json.utf8))
    }
}
