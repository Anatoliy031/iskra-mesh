import Foundation
import CoreBluetooth

// One process-wide owner for both the radio and the persisted mirror.
// The UI owns mesh state when visible. Switching to the VM starts a new
// handshake on each surviving BLE connection, without tearing down the radio.
final class Courier: LinkEvents {
    static let shared = Courier()
    private init() {}
    private lazy var ble = BleLink(events: self)
    private lazy var lan = LanLink(events: self)
    private let store = CourierStore()
    private weak var screen: LinkEvents?
    private var foreground = false
    private var webReady = false
    private var webStarted = false
    private var webOwnsLinks = false
    private var waitingForAck = false
    private var livePeers = Set<String>()
    private var displayedPeers = Set<String>()
    private var snapshot: String?
    private var dirty = false
    private var vm: ProtocolVM?
    private var lastTick: TimeInterval = 0
    private var failure: String?
    private var unlockPending = false

    private var allowed = UserDefaults.standard.object(forKey: "iskra.bgAllowed") as? Bool ?? true {
        didSet { UserDefaults.standard.set(allowed, forKey: "iskra.bgAllowed") }
    }
    private var enabled = UserDefaults.standard.bool(forKey: "iskra.networkEnabled") {
        didSet { UserDefaults.standard.set(enabled, forKey: "iskra.networkEnabled") }
    }

    private var ui: LinkEvents? { foreground && webReady ? screen : nil }
    private var webActive: Bool { ui != nil && webStarted && !waitingForAck && !dirty && enabled }

    // Called during didFinishLaunching, before scene creation. If CoreBluetooth
    // restores a terminated process, recreate managers with their stable IDs.
    func launch() {
        do {
            if let value = try store.read() {
                guard value.first == "0" || value.first == "1" else { throw CourierStore.Failure.storage }
                snapshot = String(value.dropFirst())
                dirty = value.first == "1"
            }
            unlockPending = false
            failure = nil
            update()
        } catch {
            unlockPending = true
            failure = "Фоновая очередь недоступна. Разблокируйте iPhone и откройте приложение."
        }
    }

    func unlocked() {
        if unlockPending { launch(); report() }
    }

    func attach(_ owner: LinkEvents) {
        if screen !== owner {
            webReady = false
            webStarted = false
            displayedPeers.removeAll()
            screen = owner
        }
        foreground = true
        update()
        if !waitingForAck { ui?.emit("bgResume", peer: nil, data: nil) }
        report()
    }

    func background(_ owner: LinkEvents) {
        guard owner === screen else { return }
        foreground = false
        waitingForAck = false
        update()
    }

    func webTerminated(_ owner: LinkEvents) {
        guard owner === screen else { return }
        webReady = false
        webStarted = false
        waitingForAck = false
        displayedPeers.removeAll()
        update()
    }

    private func persist(_ value: String, dirty: Bool) throws {
        guard value.utf8.count <= 32 * 1024 * 1024 else { throw CourierStore.Failure.storage }
        // Dirty bit and state commit together, before a receipt is broadcast.
        try store.write((dirty ? "1" : "0") + value)
        snapshot = value
        self.dirty = dirty
        failure = nil
    }

    private func report() {
        guard let ui = ui else { return }
        let bluetoothAllowed = CBManager.authorization != .denied && CBManager.authorization != .restricted
        let running = enabled && allowed && snapshot != nil && failure == nil && bluetoothAllowed && ble.available
        let detail: String
        if let message = failure { detail = message }
        else if !allowed { detail = "При сворачивании обмен остановится." }
        else if !enabled { detail = "Поиск устройств остановлен." }
        else if !bluetoothAllowed { detail = "Разрешите Bluetooth в настройках iPhone." }
        else if !ble.available { detail = "Ожидание Bluetooth. Проверьте, что он включён на iPhone." }
        else { detail = "В фоне iOS допускает только обмен по Bluetooth. После смахивания откройте «Искру» снова." }
        let payload: [String: Any] = ["allowed": allowed, "running": running, "stopped": false, "detail": detail]
        if let bytes = try? JSONSerialization.data(withJSONObject: payload) {
            ui.emit("bgStatus", peer: nil, data: String(decoding: bytes, as: UTF8.self))
        }
    }

    private func update() {
        if let ui = ui {
            vm = nil
            // A stale WK page cannot replace a newer snapshot until it confirms
            // applying the changes. In-flight background frames can be retried
            // via a fresh handshake once the foreground page has taken over.
            if let snapshot = snapshot, dirty && !waitingForAck {
                waitingForAck = true
                ui.emit("bgState", peer: nil, data: snapshot)
            }
            if !webActive { webOwnsLinks = false }
            if webActive && !webOwnsLinks {
                webOwnsLinks = true
                ble.setBackground(false)
                ble.start()
                lan.start()
                for peer in displayedPeers.subtracting(livePeers) { ui.down(peer) }
                for peer in livePeers { ui.up(peer) }
                displayedPeers = livePeers
            } else if !enabled {
                ble.stop()
                lan.stop()
            }
            return
        }

        webOwnsLinks = false
        // Bonjour and WebKit cannot service background traffic. The VM only
        // does work on actual Bluetooth events; iOS may suspend between them.
        lan.stop()
        guard enabled && allowed, let snapshot = snapshot, failure == nil else {
            vm = nil
            ble.stop()
            return
        }
        guard vm == nil else { return }
        do {
            vm = try ProtocolVM(snapshot: snapshot)
            lastTick = ProcessInfo.processInfo.systemUptime
            ble.setBackground(true)
            ble.start()
            for peer in livePeers where peer.hasPrefix("ble:") {
                try run("up", peer, "")
            }
        } catch { workerFailed() }
    }

    private func workerFailed() {
        vm = nil
        failure = "Фоновая передача прервана. Откройте «Искру» и проверьте свободное место."
        ble.stop()
    }

    private func run(_ type: String, _ peer: String, _ data: String) throws {
        guard let vm = vm else { return }
        let result = try vm.step(type, peer, data)
        if let next = result.snapshot { try persist(next, dirty: true) }
        for frame in result.frames where frame.count == 2 && frame[1].utf8.count <= 4096 {
            if livePeers.contains(frame[0]) { ble.send(frame[0], frame[1]) }
        }
    }

    func emit(_ type: String, peer: String?, data: String?) {
        guard let id = peer else {
            ui?.emit(type, peer: nil, data: data)
            if type == "status" { report() }
            return
        }
        if type == "up" { livePeers.insert(id) }
        if type == "down" { livePeers.remove(id) }
        if webActive, let ui = ui {
            if type == "up" { displayedPeers.insert(id) }
            if type == "down" { displayedPeers.remove(id) }
            ui.emit(type, peer: id, data: data)
        } else if vm != nil && id.hasPrefix("ble:") {
            do {
                let t = ProcessInfo.processInfo.systemUptime
                if t - lastTick >= 5 {
                    lastTick = t
                    try run("tick", "", "")
                }
                try run(type, id, data ?? "")
            } catch { workerFailed() }
        }
    }

    func command(_ op: String, data: String, peer: String?, from owner: LinkEvents) {
        guard screen === owner else { return }
        switch op {
        case "bgHello":
            webReady = true
            update()
            report()
        case "bgSync":
            guard ui != nil, !waitingForAck, !dirty, !unlockPending,
                  (data != snapshot || failure != nil), !data.isEmpty else { return }
            do {
                let recovering = failure != nil
                try persist(data, dirty: false)
                if recovering { report() }
            } catch {
                failure = "Не удалось сохранить фоновую очередь."
                report()
            }
        case "bgAck":
            guard ui != nil, waitingForAck, let snapshot = snapshot else { return }
            do {
                try persist(snapshot, dirty: false)
                waitingForAck = false
                update()
            } catch {
                failure = "Не удалось подтвердить загрузку очереди. Проверьте свободное место."
                report()
            }
        case "bgClear":
            vm = nil
            snapshot = nil
            dirty = false
            waitingForAck = false
            unlockPending = false
            enabled = false
            webStarted = false
            do { try store.clear(); failure = nil }
            catch { failure = "Не удалось удалить фоновую очередь." }
            update()
            report()
        case "background":
            allowed = data == "on"
            update()
            report()
        case "start":
            guard ui != nil else { return }
            enabled = true
            webStarted = true
            update()
            report()
        case "stopBLE":
            enabled = false
            webStarted = false
            update()
            report()
        case "send":
            guard webActive, let id = peer, livePeers.contains(id),
                  !data.isEmpty, data.utf8.count <= 4096 else { return }
            if id.hasPrefix("ble:") { ble.send(id, data) }
            if id.hasPrefix("lan:") { lan.send(id, data) }
        default: break
        }
    }
}
