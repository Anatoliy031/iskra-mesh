import Foundation
import Network

// A smaller Bonjour name dials a larger one. Both peers send unmodified UTF-8
// strings followed by LF. There is no separate transport-level handshake.
final class LanLink {
    private final class Pipe {
        let id = "lan:" + UUID().uuidString
        let socket: NWConnection
        let dialled: String?
        let created = ProcessInfo.processInfo.systemUptime
        var online = false
        var buffer = Data()
        var pending = 0

        init(_ socket: NWConnection, dialled: String?) {
            self.socket = socket
            self.dialled = dialled
        }
    }

    private let service = "_iskra._tcp"
    private weak var events: LinkEvents?
    private var name = ""
    private var listener: NWListener?
    private var browser: NWBrowser?
    private var timer: Timer?
    private var peers = [String: NWEndpoint]()
    private var attempts = [String: TimeInterval]()
    private var pipes = [String: Pipe]()
    private var warned = false
    private var now: TimeInterval { ProcessInfo.processInfo.systemUptime }

    init(events: LinkEvents) { self.events = events }

    private func localTCP() -> NWParameters {
        let parameters = NWParameters.tcp
        parameters.includePeerToPeer = true
        parameters.prohibitedInterfaceTypes = [.cellular]
        return parameters
    }

    func start() {
        guard timer == nil else { return }
        name = UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased()
        warned = false
        timer = Timer.scheduledTimer(withTimeInterval: 3, repeats: true) { [weak self] _ in
            self?.maintain()
        }
        maintain()
    }

    func stop() {
        timer?.invalidate()
        timer = nil
        listener?.cancel()
        listener = nil
        browser?.cancel()
        browser = nil
        peers.removeAll()
        attempts.removeAll()
        for pipe in Array(pipes.values) { close(pipe) }
    }

    private func warn() {
        guard !warned else { return }
        warned = true
        events?.status("Для связи по Wi-Fi разрешите «ИСКРЕ» доступ к локальной сети")
    }

    private func listen() {
        guard let server = try? NWListener(using: localTCP()) else { warn(); return }
        listener = server
        server.service = NWListener.Service(name: name, type: service)
        server.stateUpdateHandler = { [weak self, weak server] state in
            guard let self = self, let server = server, self.listener === server else { return }
            if case .failed = state {
                self.warn()
                server.cancel()
                self.listener = nil
            }
        }
        server.newConnectionHandler = { [weak self, weak server] socket in
            guard let self = self, let server = server, self.listener === server,
                  self.pipes.values.filter({ $0.dialled == nil }).count < 8 else {
                socket.cancel()
                return
            }
            self.attach(Pipe(socket, dialled: nil))
        }
        server.start(queue: .main)
    }

    private func browse() {
        let finder = NWBrowser(for: .bonjour(type: service, domain: nil), using: localTCP())
        browser = finder
        finder.stateUpdateHandler = { [weak self, weak finder] state in
            guard let self = self, let finder = finder, self.browser === finder else { return }
            switch state {
            case .failed:
                self.warn()
                finder.cancel()
                self.browser = nil
                self.peers.removeAll()
            case .waiting: self.warn()
            default: break
            }
        }
        finder.browseResultsChangedHandler = { [weak self, weak finder] results, _ in
            guard let self = self, let finder = finder, self.browser === finder else { return }
            self.peers.removeAll()
            for item in results {
                guard case let .service(remote, _, _, _) = item.endpoint,
                      remote.utf8.count == 32, remote.allSatisfy({ "0123456789abcdef".contains($0) }),
                      remote > self.name else { continue }
                self.peers[remote] = item.endpoint
                if self.peers.count == 128 { break }
            }
            self.connect()
        }
        finder.start(queue: .main)
    }

    private func maintain() {
        if listener == nil { listen() }
        if browser == nil { browse() }
        for pipe in Array(pipes.values) where !pipe.online && now - pipe.created > 12 {
            close(pipe)
        }
        attempts = attempts.filter { now - $0.value < 120 }
        connect()
    }

    private func connect() {
        let outgoing = pipes.values.filter { $0.dialled != nil }
        let busy = Set(outgoing.compactMap { $0.dialled })
        let candidates = peers.keys.filter { !busy.contains($0) && now - (attempts[$0] ?? -10) >= 6 }
            .sorted { (attempts[$0] ?? -10) < (attempts[$1] ?? -10) }
        guard !candidates.isEmpty else { return }
        var available = 4 - outgoing.count
        if available == 0, let oldest = outgoing.min(by: { $0.created < $1.created }),
           now - oldest.created > 60 {
            close(oldest)
            available += 1
        }
        for remote in candidates.prefix(available) {
            guard let endpoint = peers[remote] else { continue }
            attempts[remote] = now
            attach(Pipe(NWConnection(to: endpoint, using: localTCP()), dialled: remote))
        }
    }

    private func attach(_ pipe: Pipe) {
        pipes[pipe.id] = pipe
        pipe.socket.stateUpdateHandler = { [weak self, weak pipe] state in
            guard let self = self, let pipe = pipe, self.pipes[pipe.id] === pipe else { return }
            switch state {
            case .ready where !pipe.online:
                pipe.online = true
                self.events?.up(pipe.id)
                self.read(pipe)
            case .failed, .cancelled: self.close(pipe)
            case .waiting where pipe.online: self.close(pipe)
            default: break
            }
        }
        pipe.socket.start(queue: .main)
    }

    private func read(_ pipe: Pipe) {
        pipe.socket.receive(minimumIncompleteLength: 1, maximumLength: 8192) {
            [weak self, weak pipe] data, _, ended, error in
            guard let self = self, let pipe = pipe, self.pipes[pipe.id] === pipe else { return }
            if let data = data {
                pipe.buffer.append(data)
                while let index = pipe.buffer.firstIndex(of: 10) {
                    let bytes = pipe.buffer[..<index]
                    guard !bytes.isEmpty, bytes.count <= 4096,
                          let line = String(data: bytes, encoding: .utf8) else {
                        self.close(pipe)
                        return
                    }
                    pipe.buffer.removeSubrange(...index)
                    self.events?.receive(pipe.id, line)
                }
            }
            if ended || error != nil || pipe.buffer.count > 4096 {
                self.close(pipe)
            } else {
                self.read(pipe)
            }
        }
    }

    private func close(_ pipe: Pipe) {
        guard pipes.removeValue(forKey: pipe.id) != nil else { return }
        pipe.socket.cancel()
        if pipe.online { events?.down(pipe.id) }
    }

    func send(_ peer: String, _ text: String) {
        guard let pipe = pipes[peer], pipe.online, !text.utf8.contains(10) else { return }
        let bytes = Data((text + "\n").utf8)
        guard pipe.pending + bytes.count <= 262144 else { close(pipe); return }
        pipe.pending += bytes.count
        pipe.socket.send(content: bytes, completion: .contentProcessed { [weak self, weak pipe] error in
            guard let self = self, let pipe = pipe else { return }
            pipe.pending -= bytes.count
            if error != nil { self.close(pipe) }
        })
    }
}
