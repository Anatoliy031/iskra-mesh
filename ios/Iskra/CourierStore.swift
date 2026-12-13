import Foundation
import CryptoKit
import Security

// CoreBluetooth may relaunch us while the phone is locked. The background
// snapshot must be readable after the first unlock, even without WebKit.
final class CourierStore {
    enum Failure: Error { case key, storage }

    private let query: [String: Any] = [
        kSecClass as String: kSecClassGenericPassword,
        kSecAttrService as String: (Bundle.main.bundleIdentifier ?? "org.iskra.direct") + ".courier",
        kSecAttrAccount as String: "background-v1"
    ]
    private var cached: SymmetricKey?

    private func key(create: Bool) throws -> SymmetricKey {
        if let cached = cached { return cached }
        var find = query
        find[kSecReturnData as String] = true
        find[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        let status = SecItemCopyMatching(find as CFDictionary, &item)
        let result: SymmetricKey
        if status == errSecSuccess, let bytes = item as? Data, bytes.count == 32 {
            result = SymmetricKey(data: bytes)
        } else if status == errSecItemNotFound && create {
            result = SymmetricKey(size: .bits256)
            var add = query
            add[kSecValueData as String] = result.withUnsafeBytes { Data($0) }
            add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
            guard SecItemAdd(add as CFDictionary, nil) == errSecSuccess else { throw Failure.key }
        } else {
            throw Failure.key
        }
        cached = result
        return result
    }

    private func path() throws -> URL {
        let fm = FileManager.default
        var dir = try fm.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil,
                             create: true).appendingPathComponent("Courier", isDirectory: true)
        if !fm.fileExists(atPath: dir.path) {
            try fm.createDirectory(at: dir, withIntermediateDirectories: true,
                                   attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication])
            var values = URLResourceValues()
            values.isExcludedFromBackup = true
            try dir.setResourceValues(values)
        }
        return dir.appendingPathComponent("queue.dat")
    }

    func read() throws -> String? {
        let file = try path()
        guard FileManager.default.fileExists(atPath: file.path) else { return nil }
        let box = try AES.GCM.SealedBox(combined: Data(contentsOf: file))
        let data = try AES.GCM.open(box, using: key(create: false))
        guard let result = String(data: data, encoding: .utf8) else { throw Failure.storage }
        return result
    }

    func write(_ value: String) throws {
        let payload = try AES.GCM.seal(Data(value.utf8), using: key(create: true))
        guard let data = payload.combined else { throw Failure.storage }
        try data.write(to: path(), options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }

    func clear() throws {
        cached = nil
        let status = SecItemDelete(query as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else { throw Failure.key }
        let file = try path()
        if FileManager.default.fileExists(atPath: file.path) { try FileManager.default.removeItem(at: file) }
    }
}
