import CoreBluetooth
import Foundation

// Same framing as Android BleLink.Frames. Bits 7/6 of the first octet mark
// first/last fragment. The remaining six bits are a wrapping sequence number.
// Split before UTF-8 decoding, since a fragment can end inside a code point.
private final class BleFrames {
    let peer = "ble:" + UUID().uuidString
    var online = false
    private var queue = [Data]()
    private var pending = 0
    private var position = 0
    private var sequence: UInt8 = 0
    private var expected: UInt8 = 0
    private var partial: Data?

    func enqueue(_ text: String) -> Bool {
        let bytes = Data(text.utf8)
        guard !bytes.isEmpty, bytes.count <= 4096,
              queue.count < 128, pending + bytes.count <= 32768 else { return false }
        queue.append(bytes)
        pending += bytes.count
        return true
    }

    // Only advance after CoreBluetooth has actually accepted this fragment.
    func transmit(maximum: Int, send: (Data) -> Bool) -> Bool {
        guard let message = queue.first, maximum >= 2 else { return false }
        let length = min(maximum - 1, 508, message.count - position)
        let end = position + length
        var header = sequence
        if position == 0 { header |= 0x80 }
        if end == message.count { header |= 0x40 }
        var packet = Data([header])
        packet.append(message[position..<end])
        guard send(packet) else { return false }
        if end == message.count {
            queue.removeFirst()
            pending -= message.count
            position = 0
            sequence = 0
        } else {
            position = end
            sequence = (sequence + 1) & 63
        }
        return true
    }

    func accept(_ packet: Data) -> String? {
        guard let header = packet.first, (2...509).contains(packet.count) else {
            partial = nil
            return nil
        }
        if header & 0x80 != 0 {
            expected = 0
            partial = Data()
        }
        guard let count = partial?.count, header & 63 == expected,
              count + packet.count - 1 <= 4096 else {
            partial = nil
            return nil
        }
        partial?.append(packet.dropFirst())
        expected = (expected + 1) & 63
        guard header & 0x40 != 0, let complete = partial else { return nil }
        partial = nil
        return String(data: complete, encoding: .utf8)
    }
}

final class BleLink: NSObject, CBCentralManagerDelegate, CBPeripheralDelegate, CBPeripheralManagerDelegate {
    // Stable across upgrades. Both managers are rebuilt by the app delegate even
    // when CoreBluetooth launches us without creating a foreground scene.
    private let centralRestorationID = "org.iskra.direct.central"
    private let peripheralRestorationID = "org.iskra.direct.peripheral"
    private let serviceID = CBUUID(string: "27312c80-1427-467c-866b-1e85a8e8ed76")
    private let rxID = CBUUID(string: "27312c81-1427-467c-866b-1e85a8e8ed76")
    private let txID = CBUUID(string: "27312c82-1427-467c-866b-1e85a8e8ed76")
    private weak var events: LinkEvents?
    private var timer: Timer?
    private var background = false
    private var scanner: CBCentralManager?
    private var server: CBPeripheralManager?
    private var localTX: CBMutableCharacteristic?
    private var publishing = false
    private var discardRestoredService = false
    private var previousStatus: String?

    private struct Candidate {
        let device: CBPeripheral
        var seen: TimeInterval
        var tried: TimeInterval = -10
    }

    private final class Outbound {
        let device: CBPeripheral
        let stream = BleFrames()
        let created = ProcessInfo.processInfo.systemUptime
        var active = ProcessInfo.processInfo.systemUptime
        var rx: CBCharacteristic?
        var writing = false
        var negotiating = false
        var reconnecting = false
        init(_ device: CBPeripheral) { self.device = device }
    }

    private var candidates = [UUID: Candidate]()
    private var outgoing: Outbound?
    private var incoming = [UUID: (client: CBCentral, stream: BleFrames)]()
    private var now: TimeInterval { ProcessInfo.processInfo.systemUptime }
    var available: Bool { scanner?.state == .poweredOn || server?.state == .poweredOn }

    init(events: LinkEvents) {
        self.events = events
        super.init()
    }

    func start() {
        guard scanner == nil else { return }
        previousStatus = nil
        scanner = CBCentralManager(delegate: self, queue: .main, options: [
            CBCentralManagerOptionShowPowerAlertKey: false,
            CBCentralManagerOptionRestoreIdentifierKey: centralRestorationID
        ])
        server = CBPeripheralManager(delegate: self, queue: .main, options: [
            CBPeripheralManagerOptionShowPowerAlertKey: false,
            CBPeripheralManagerOptionRestoreIdentifierKey: peripheralRestorationID
        ])
        setBackground(background)
    }

    func setBackground(_ bg: Bool) {
        background = bg
        if bg {
            timer?.invalidate()
            timer = nil
        } else if scanner != nil && timer == nil {
            timer = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] _ in
                self?.rotate()
            }
        }
    }

    func stop() {
        timer?.invalidate()
        timer = nil
        if scanner?.state == .poweredOn { scanner?.stopScan() }
        disconnect()
        candidates.removeAll()
        if server?.state == .poweredOn {
            server?.stopAdvertising()
            server?.removeAllServices()
        }
        resetServer()
        scanner?.delegate = nil
        server?.delegate = nil
        scanner = nil
        server = nil
    }

    private func status(_ text: String) {
        guard previousStatus != text else { return }
        previousStatus = text
        events?.status(text)
    }

    // MARK: Central role

    func centralManager(_ central: CBCentralManager, willRestoreState dict: [String: Any]) {
        guard central === scanner else { return }
        // CoreBluetooth preserves the connection, not our partial framing state.
        // Issue a fresh protocol greeting once notifications are available.
        let devices = dict[CBCentralManagerRestoredStatePeripheralsKey] as? [CBPeripheral] ?? []
        for device in devices {
            guard device.state == .connected || device.state == .connecting else { continue }
            if outgoing != nil {
                if central.state == .poweredOn { central.cancelPeripheralConnection(device) }
                continue
            }
            let link = Outbound(device)
            outgoing = link
            device.delegate = self
            if central.state == .poweredOn { negotiate(link) }
        }
    }

    func centralManagerDidUpdateState(_ central: CBCentralManager) {
        guard central === scanner else { return }
        if central.state != .poweredOn {
            disconnect()
            candidates.removeAll()
        }
        switch central.state {
        case .poweredOn:
            if !central.isScanning {
                central.scanForPeripherals(withServices: [serviceID],
                                           options: [CBCentralManagerScanOptionAllowDuplicatesKey: true])
            }
            if let link = outgoing { negotiate(link) }
            status("Bluetooth · поиск рядом")
        case .poweredOff: status("Включите Bluetooth")
        case .unauthorized: status("Разрешите «ИСКРЕ» использовать Bluetooth в настройках iPhone")
        case .unsupported: status("Bluetooth недоступен")
        default: break
        }
    }

    func centralManager(_ central: CBCentralManager, didDiscover peripheral: CBPeripheral,
                        advertisementData: [String: Any], rssi RSSI: NSNumber) {
        guard central === scanner else { return }
        let id = peripheral.identifier
        if candidates[id] != nil {
            candidates[id]?.seen = now
        } else if candidates.count < 128 {
            candidates[id] = Candidate(device: peripheral, seen: now)
        }
        // The system can suspend timers immediately after this callback.
        // Background scans may report this peripheral only once.
        if background { rotate() }
    }

    private func rotate() {
        guard let central = scanner, central.state == .poweredOn else { return }
        let time = now
        candidates = candidates.filter { time - $0.value.seen <= 30 }
        if let link = outgoing {
            let idle = time - link.active
            let other = candidates.values.contains {
                $0.device.identifier != link.device.identifier &&
                    time - $0.seen <= 7 && time - $0.tried >= 5 && incoming[$0.device.identifier] == nil
            }
            // In the background the only known peer may not be rediscovered.
            // Keep a working link until a new contact or a disconnect event.
            let stalled = !link.stream.online && idle > 15
            let rotateForeground = !background && (time - link.created > 60 || idle > 45)
            let rotateBackground = background && other &&
                (link.reconnecting || (link.stream.online && idle > 2 && !link.writing))
            guard stalled || rotateForeground || rotateBackground else { return }
            disconnect()
        }
        let choices = candidates.values.filter {
            time - $0.seen <= 7 && time - $0.tried >= 5 && incoming[$0.device.identifier] == nil
        }
        guard let next = choices.min(by: { $0.tried < $1.tried }) else { return }
        candidates[next.device.identifier]?.tried = time
        outgoing = Outbound(next.device)
        next.device.delegate = self
        central.connect(next.device, options: nil)
    }

    private func disconnect() {
        guard let link = outgoing else { return }
        outgoing = nil
        link.device.delegate = nil
        candidates[link.device.identifier]?.tried = now
        if scanner?.state == .poweredOn, link.device.state != .disconnected {
            scanner?.cancelPeripheralConnection(link.device)
        }
        if link.stream.online { events?.down(link.stream.peer) }
    }

    func centralManager(_ central: CBCentralManager, didConnect peripheral: CBPeripheral) {
        guard central === scanner, let link = outgoing, peripheral === link.device else { return }
        negotiate(link)
    }

    private func negotiate(_ link: Outbound) {
        let device = link.device
        guard device.state == .connected, !link.negotiating else { return }
        link.negotiating = true
        link.reconnecting = false
        link.active = now
        if let service = device.services?.first(where: { $0.uuid == serviceID }) {
            let ids = service.characteristics?.map { $0.uuid } ?? []
            if ids.contains(txID) && ids.contains(rxID) {
                subscribe(link, service)
            } else {
                device.discoverCharacteristics([rxID, txID], for: service)
            }
        } else {
            device.discoverServices([serviceID])
        }
    }

    func centralManager(_ central: CBCentralManager, didFailToConnect peripheral: CBPeripheral,
                        error: Error?) {
        guard central === scanner, peripheral === outgoing?.device else { return }
        disconnect()
        rotate()
    }

    func centralManager(_ central: CBCentralManager, didDisconnectPeripheral peripheral: CBPeripheral,
                        error: Error?) {
        guard central === scanner, let old = outgoing, peripheral === old.device else { return }
        let retry = background && old.stream.online && now - old.created >= 15
        disconnect()
        rotate()
        // A locked iPhone can get only one discovery event per advertiser.
        // Leave a system-managed reconnect pending for a known healthy peer.
        // A fresh discovery can displace this request without a timer.
        if retry && outgoing == nil && central === scanner && central.state == .poweredOn &&
            incoming[peripheral.identifier] == nil {
            let link = Outbound(peripheral)
            link.reconnecting = true
            outgoing = link
            peripheral.delegate = self
            central.connect(peripheral, options: nil)
        }
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverServices error: Error?) {
        guard peripheral === outgoing?.device else { return }
        guard error == nil, let service = peripheral.services?.first(where: { $0.uuid == serviceID }) else {
            disconnect()
            return
        }
        peripheral.discoverCharacteristics([rxID, txID], for: service)
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverCharacteristicsFor service: CBService,
                    error: Error?) {
        guard let link = outgoing, peripheral === link.device else { return }
        guard error == nil, service.uuid == serviceID else { disconnect(); return }
        subscribe(link, service)
    }

    private func subscribe(_ link: Outbound, _ service: CBService) {
        guard let rx = service.characteristics?.first(where: { $0.uuid == rxID }),
              let tx = service.characteristics?.first(where: { $0.uuid == txID }),
              rx.properties.contains(.write), tx.properties.contains(.notify) else {
            disconnect()
            return
        }
        link.rx = rx
        if tx.isNotifying {
            online(link)
        } else {
            link.device.setNotifyValue(true, for: tx)
        }
    }

    func peripheral(_ peripheral: CBPeripheral, didUpdateNotificationStateFor characteristic: CBCharacteristic,
                    error: Error?) {
        guard let link = outgoing, peripheral === link.device, characteristic.uuid == txID else { return }
        guard error == nil, characteristic.isNotifying else { disconnect(); return }
        online(link)
    }

    private func online(_ link: Outbound) {
        if !link.stream.online {
            link.stream.online = true
            link.active = now
            events?.up(link.stream.peer)
        }
    }

    func peripheral(_ peripheral: CBPeripheral, didUpdateValueFor characteristic: CBCharacteristic,
                    error: Error?) {
        guard let link = outgoing, peripheral === link.device, characteristic.uuid == txID else { return }
        guard error == nil, let data = characteristic.value else { disconnect(); return }
        link.active = now
        if let text = link.stream.accept(data), link.stream.online {
            events?.receive(link.stream.peer, text)
        }
    }

    func peripheral(_ peripheral: CBPeripheral, didWriteValueFor characteristic: CBCharacteristic,
                    error: Error?) {
        guard let link = outgoing, peripheral === link.device, characteristic.uuid == rxID else { return }
        guard error == nil else { disconnect(); return }
        link.writing = false
        link.active = now
        writeNext(link)
    }

    private func writeNext(_ link: Outbound) {
        guard !link.writing, let rx = link.rx else { return }
        // iOS may report 512 bytes for a long write. Limit to a single ATT
        // request because the Android server does not accept prepared writes.
        let limit = min(link.device.maximumWriteValueLength(for: .withoutResponse),
                        link.device.maximumWriteValueLength(for: .withResponse))
        link.writing = link.stream.transmit(maximum: limit) { data in
            link.device.writeValue(data, for: rx, type: .withResponse)
            return true
        }
    }

    // MARK: Peripheral role

    private func resetServer() {
        discardRestoredService = false
        publishing = false
        localTX = nil
        for link in incoming.values { events?.down(link.stream.peer) }
        incoming.removeAll()
    }

    func peripheralManager(_ peripheral: CBPeripheralManager, willRestoreState dict: [String: Any]) {
        guard peripheral === server else { return }
        let services = dict[CBPeripheralManagerRestoredStateServicesKey] as? [CBMutableService] ?? []
        guard let service = services.first(where: { $0.uuid == serviceID }),
              let rx = service.characteristics?.first(where: { $0.uuid == rxID }),
              let tx = service.characteristics?.first(where: { $0.uuid == txID }) as? CBMutableCharacteristic,
              rx.properties.contains(.write), tx.properties.contains(.notify) else {
            discardRestoredService = true
            return
        }
        localTX = tx
    }

    func peripheralManagerDidUpdateState(_ peripheral: CBPeripheralManager) {
        guard peripheral === server else { return }
        guard peripheral.state == .poweredOn else { resetServer(); return }
        if discardRestoredService {
            peripheral.stopAdvertising()
            peripheral.removeAllServices()
            resetServer()
        }
        if let tx = localTX {
            // Restored subscribers do not necessarily call didSubscribe again.
            for client in tx.subscribedCentrals ?? [] { addClient(client) }
            if !publishing { advertise(peripheral) }
            return
        }
        let service = CBMutableService(type: serviceID, primary: true)
        let rx = CBMutableCharacteristic(type: rxID, properties: [.write], value: nil, permissions: [.writeable])
        let tx = CBMutableCharacteristic(type: txID, properties: [.notify], value: nil, permissions: [])
        localTX = tx
        service.characteristics = [rx, tx]
        publishing = true
        peripheral.add(service)
    }

    func peripheralManager(_ peripheral: CBPeripheralManager, didAdd service: CBService, error: Error?) {
        guard peripheral === server, service.uuid == serviceID else { return }
        publishing = false
        guard error == nil else { localTX = nil; status("Bluetooth · доступен только поиск"); return }
        advertise(peripheral)
    }

    private func advertise(_ peripheral: CBPeripheralManager) {
        if !peripheral.isAdvertising {
            peripheral.startAdvertising([CBAdvertisementDataServiceUUIDsKey: [serviceID]])
        }
    }

    func peripheralManagerDidStartAdvertising(_ peripheral: CBPeripheralManager, error: Error?) {
        if peripheral === server, error != nil { status("Bluetooth · доступен только поиск") }
    }

    func peripheralManager(_ peripheral: CBPeripheralManager, central: CBCentral,
                           didSubscribeTo characteristic: CBCharacteristic) {
        guard peripheral === server, characteristic.uuid == txID else { return }
        addClient(central)
    }

    private func addClient(_ central: CBCentral) {
        guard incoming[central.identifier] == nil, incoming.count < 4 else { return }
        let stream = BleFrames()
        stream.online = true
        incoming[central.identifier] = (central, stream)
        events?.up(stream.peer)
    }

    func peripheralManager(_ peripheral: CBPeripheralManager, central: CBCentral,
                           didUnsubscribeFrom characteristic: CBCharacteristic) {
        guard peripheral === server, characteristic.uuid == txID,
              let link = incoming.removeValue(forKey: central.identifier) else { return }
        events?.down(link.stream.peer)
    }

    func peripheralManager(_ peripheral: CBPeripheralManager, didReceiveWrite requests: [CBATTRequest]) {
        guard let first = requests.first else { return }
        guard peripheral === server, requests.allSatisfy({
            $0.characteristic.uuid == rxID && $0.offset == 0 && $0.value != nil &&
            incoming[$0.central.identifier] != nil
        }) else {
            peripheral.respond(to: first, withResult: .requestNotSupported)
            return
        }
        peripheral.respond(to: first, withResult: .success)
        for request in requests {
            if let stream = incoming[request.central.identifier]?.stream,
               let value = request.value, let text = stream.accept(value) {
                events?.receive(stream.peer, text)
            }
        }
    }

    func peripheralManagerIsReady(toUpdateSubscribers peripheral: CBPeripheralManager) {
        guard peripheral === server else { return }
        for link in incoming.values { notify(link.client, link.stream) }
    }

    private func notify(_ client: CBCentral, _ stream: BleFrames) {
        guard let server = server, let tx = localTX else { return }
        while stream.transmit(maximum: client.maximumUpdateValueLength, send: {
            server.updateValue($0, for: tx, onSubscribedCentrals: [client])
        }) {}
    }

    func send(_ peer: String, _ text: String) {
        if let link = outgoing, link.stream.peer == peer, link.stream.online {
            if link.stream.enqueue(text) { writeNext(link) }
            else { status("Bluetooth · очередь заполнена") }
        } else if let link = incoming.values.first(where: { $0.stream.peer == peer }) {
            if link.stream.enqueue(text) { notify(link.client, link.stream) }
            else { status("Bluetooth · очередь заполнена") }
        }
    }
}
