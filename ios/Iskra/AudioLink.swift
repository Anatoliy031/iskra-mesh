import AVFoundation
import Foundation

// WKWebView local files do not consistently expose getUserMedia. Use the
// microphone directly, pass only live mono PCM and never write recordings.
final class AudioLink {
    typealias Event = ([String: Any], @escaping () -> Void) -> Void
    private let event: Event
    private let session = AVAudioSession.sharedInstance()
    private var engine: AVAudioEngine?
    private var generation: UUID?
    private var interrupted: NSObjectProtocol?

    init(event: @escaping Event) {
        self.event = event
        interrupted = NotificationCenter.default.addObserver(
            forName: AVAudioSession.interruptionNotification, object: session, queue: .main
        ) { [weak self] notification in
            guard let code = notification.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
                  code == AVAudioSession.InterruptionType.began.rawValue else { return }
            self?.stop()
        }
    }

    deinit {
        if let interrupted = interrupted { NotificationCenter.default.removeObserver(interrupted) }
    }

    func prepare() {
        guard generation == nil else { return }
        do {
            try session.setCategory(.playback, mode: .default)
            try session.setActive(true)
        } catch {
            event(["type": "error", "data": "Не удалось включить воспроизведение"]) {}
        }
    }

    func listen() {
        guard generation == nil else { return }
        let id = UUID()
        generation = id
        session.requestRecordPermission { [weak self] granted in
            DispatchQueue.main.async {
                guard let self = self, self.generation == id else { return }
                if granted {
                    self.start(id)
                } else {
                    self.fail("Разрешите «ИСКРЕ» доступ к микрофону в настройках iPhone")
                }
            }
        }
    }

    func stop(notify: Bool = true) {
        guard generation != nil else { return }
        generation = nil
        if let engine = engine {
            engine.inputNode.removeTap(onBus: 0)
            engine.stop()
            self.engine = nil
        }
        try? session.setActive(false, options: .notifyOthersOnDeactivation)
        if notify { event(["type": "stopped"]) {} }
    }

    private func fail(_ message: String) {
        stop(notify: false)
        event(["type": "error", "data": message]) {}
    }

    private func start(_ id: UUID) {
        do {
            try session.setCategory(.playAndRecord, mode: .measurement, options: [.defaultToSpeaker])
            try? session.setPreferredSampleRate(48000)
            try session.setActive(true)
            if let mic = session.availableInputs?.first(where: { $0.portType == .builtInMic }) {
                try? session.setPreferredInput(mic)
            }

            let engine = AVAudioEngine()
            let input = engine.inputNode
            let format = input.outputFormat(forBus: 0)
            guard format.sampleRate > 0, format.channelCount > 0,
                  format.commonFormat == .pcmFormatFloat32 else {
                fail("Микрофон недоступен")
                return
            }
            // Keep the WebKit queue bounded. A gap would corrupt the signal.
            let permits = DispatchSemaphore(value: 48)
            input.installTap(onBus: 0, bufferSize: 2048, format: nil) { [weak self] buffer, _ in
                guard let channel = buffer.floatChannelData?[0] else { return }
                let rate = buffer.format.sampleRate
                let block = max(1, Int(rate / 10))
                var offset = 0
                let count = Int(buffer.frameLength)
                while offset < count {
                    guard permits.wait(timeout: .now()) == .success else {
                        DispatchQueue.main.async {
                            guard let self = self, self.generation == id else { return }
                            self.fail("Приём звука прерван. Запустите приём заново.")
                        }
                        return
                    }
                    let n = min(block, count - offset)
                    var pcm = [Int16](repeating: 0, count: n)
                    for i in 0..<n {
                        let value = channel[(offset + i) * buffer.stride]
                        if value.isFinite {
                            pcm[i] = Int16((max(-1, min(1, value)) * 32767).rounded()).littleEndian
                        }
                    }
                    let text = pcm.withUnsafeBytes { Data($0).base64EncodedString() }
                    DispatchQueue.main.async {
                        guard let self = self, self.generation == id else {
                            permits.signal()
                            return
                        }
                        self.event(["type": "pcm", "rate": rate, "data": text]) { permits.signal() }
                    }
                    offset += n
                }
            }
            self.engine = engine
            engine.prepare()
            try engine.start()
            event(["type": "listening", "rate": format.sampleRate]) {}
        } catch {
            fail("Не удалось запустить микрофон. Закройте другие приложения записи и повторите.")
        }
    }
}
