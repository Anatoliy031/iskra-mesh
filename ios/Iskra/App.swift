import UIKit
import WebKit

@main
final class AppDelegate: UIResponder, UIApplicationDelegate {
    func application(_ application: UIApplication,
                     didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        Courier.shared.launch()
        return true
    }

    func applicationProtectedDataDidBecomeAvailable(_ application: UIApplication) {
        Courier.shared.unlocked()
    }
}

final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    private var main: MainController?
    private let cover = UIView()

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession,
               options connectionOptions: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene else { return }
        window = UIWindow(windowScene: scene)
    }

    func sceneWillEnterForeground(_ scene: UIScene) {
        if main == nil {
            let controller = MainController()
            main = controller
            window?.rootViewController = controller
            window?.makeKeyAndVisible()
        }
        main?.foreground = true
    }

    // Keep the pairing code and history out of the system task-switcher image.
    func sceneWillResignActive(_ scene: UIScene) {
        guard let window = window else { return }
        cover.frame = window.bounds
        cover.backgroundColor = UIColor(red: 12 / 255, green: 18 / 255, blue: 28 / 255, alpha: 1)
        cover.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        window.addSubview(cover)
    }

    func sceneDidBecomeActive(_ scene: UIScene) { cover.removeFromSuperview() }
    func sceneDidEnterBackground(_ scene: UIScene) { main?.foreground = false }
    func sceneDidDisconnect(_ scene: UIScene) { main?.foreground = false }
}

protocol LinkEvents: AnyObject {
    func emit(_ type: String, peer: String?, data: String?)
}

extension LinkEvents {
    func up(_ peer: String) { emit("up", peer: peer, data: nil) }
    func down(_ peer: String) { emit("down", peer: peer, data: nil) }
    func receive(_ peer: String, _ text: String) { emit("data", peer: peer, data: text) }
    func status(_ text: String) { emit("status", peer: nil, data: text) }
}

// WKUserContentController retains the bridge, so the view owner stays weak.
private final class Bridge: NSObject, WKScriptMessageHandler {
    weak var owner: MainController?
    func userContentController(_ userContentController: WKUserContentController,
                               didReceive message: WKScriptMessage) {
        guard message.name == "iskra", let owner = owner, message.frameInfo.isMainFrame,
              owner.isEntry(message.webView?.url),
              let json = message.body as? String, json.utf8.count <= 64 * 1024 * 1024,
              let object = try? JSONSerialization.jsonObject(with: Data(json.utf8)),
              let payload = object as? [String: Any] else { return }
        owner.handle(payload)
    }
}

final class MainController: UIViewController, WKNavigationDelegate, WKUIDelegate, LinkEvents {
    private let entry = Bundle.main.url(forResource: "index", withExtension: "html", subdirectory: "web")!
    private var web: WKWebView!
    private lazy var audio = AudioLink { [weak self] payload, done in
        guard let self = self else { done(); return }
        if let type = payload["type"] as? String, type != "pcm" {
            UIApplication.shared.isIdleTimerDisabled = self.foreground && (self.keepAwake || type == "listening")
        }
        self.dispatch(payload, done: done)
    }
    private var keepAwake = false
    var foreground = false {
        didSet {
            guard oldValue != foreground else { return }
            UIApplication.shared.isIdleTimerDisabled = foreground && keepAwake
            if foreground {
                Courier.shared.attach(self)
            } else {
                audio.stop()
                (presentedViewController as? QRScanner)?.stopCapture()
                web?.pauseAllMediaPlayback(completionHandler: nil)
                Courier.shared.background(self)
            }
        }
    }

    override var preferredStatusBarStyle: UIStatusBarStyle { .lightContent }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = UIColor(red: 12 / 255, green: 18 / 255, blue: 28 / 255, alpha: 1)
        let config = WKWebViewConfiguration()
        let bridge = Bridge()
        bridge.owner = self
        config.userContentController.add(bridge, name: "iskra")
        // Presence is the web layer's capability check. Only "iskra" accepts commands.
        config.userContentController.add(bridge, name: "iskraBackground")
        config.mediaTypesRequiringUserActionForPlayback = []
        config.allowsInlineMediaPlayback = true
        web = WKWebView(frame: .zero, configuration: config)
        web.navigationDelegate = self
        web.uiDelegate = self
        web.isOpaque = false
        web.scrollView.contentInsetAdjustmentBehavior = .never
        web.scrollView.bounces = false
        web.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(web)
        let area = view.safeAreaLayoutGuide
        NSLayoutConstraint.activate([
            web.topAnchor.constraint(equalTo: area.topAnchor),
            web.bottomAnchor.constraint(equalTo: area.bottomAnchor),
            web.leadingAnchor.constraint(equalTo: area.leadingAnchor),
            web.trailingAnchor.constraint(equalTo: area.trailingAnchor)
        ])
        loadApp()
    }

    private func loadApp() {
        web.loadFileURL(entry, allowingReadAccessTo: entry.deletingLastPathComponent())
    }

    fileprivate func isEntry(_ url: URL?) -> Bool {
        guard let url = url, url.isFileURL else { return false }
        return url.standardizedFileURL.path == entry.standardizedFileURL.path
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let local = action.targetFrame?.isMainFrame == true && isEntry(action.request.url)
        decisionHandler(local ? .allow : .cancel)
    }

    func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin,
                 initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType,
                 decisionHandler: @escaping (WKPermissionDecision) -> Void) {
        let local = foreground && frame.isMainFrame && isEntry(webView.url)
        decisionHandler(local ? .grant : .deny)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        UIApplication.shared.isIdleTimerDisabled = false
        Courier.shared.webTerminated(self)
        audio.stop(notify: false)
        loadApp()
    }

    private func dispatch(_ payload: [String: Any], done: @escaping () -> Void = {}) {
        // Keep external text and packets out of executable JavaScript source.
        web.callAsyncJavaScript("if (window.iskraEvent) window.iskraEvent(payload)",
                                arguments: ["payload": payload], in: nil, in: .page,
                                completionHandler: { _ in done() })
    }

    func emit(_ type: String, peer: String?, data: String?) {
        var payload = ["type": type]
        payload["peer"] = peer
        payload["data"] = data
        dispatch(payload)
    }

    fileprivate func handle(_ command: [String: Any]) {
        guard let op = command["op"] as? String else { return }
        if op == "stop" { audio.stop(); return }
        let data = command["data"] as? String ?? ""
        switch op {
        case "bgHello", "bgSync", "bgAck", "bgClear", "background", "start", "send", "stopBLE":
            Courier.shared.command(op, data: data, peer: command["peer"] as? String, from: self)
            return
        default: break
        }
        guard foreground else { return }
        switch op {
        case "wake":
            keepAwake = data == "on"
            UIApplication.shared.isIdleTimerDisabled = keepAwake
        case "prepare": audio.prepare()
        case "listen": audio.listen()
        case "scan":
            guard presentedViewController == nil else { return }
            let scanner = QRScanner()
            scanner.modalPresentationStyle = .fullScreen
            scanner.onScan = { [weak self] value in self?.emit("scan", peer: nil, data: value) }
            scanner.onError = { [weak self] text in self?.status(text) }
            present(scanner, animated: true)
        case "save": save(data, name: command["name"] as? String)
        case "share":
            guard !data.isEmpty, data.utf8.count <= 65536 else { return }
            share(data)
        case "copy":
            guard !data.isEmpty, data.utf8.count <= 65536 else { return }
            UIPasteboard.general.setItems([["public.utf8-plain-text": data]],
                                         options: [.localOnly: true, .expirationDate: Date().addingTimeInterval(300)])
            status("Скопировано на 5 минут")
        case "paste":
            if let value = UIPasteboard.general.string, value.utf8.count <= 65536 {
                emit("paste", peer: nil, data: value)
            } else {
                status("В буфере обмена нет подходящего текста")
            }
        default: break
        }
    }

    private func save(_ base64: String, name: String?) {
        guard let bytes = Data(base64Encoded: base64), bytes.count >= 44,
              bytes.prefix(4) == Data("RIFF".utf8), bytes[8..<12] == Data("WAVE".utf8) else {
            status("Не удалось прочитать WAV")
            return
        }
        let stem = ((name ?? "Iskra") as NSString).deletingPathExtension
        let clean = stem.prefix(80).filter { $0.isLetter || $0.isNumber || $0 == "-" || $0 == "_" }
        let output = clean.isEmpty ? "Iskra.wav" : String(clean) + ".wav"
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let file = folder.appendingPathComponent(output)
        do {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            try bytes.write(to: file, options: [.atomic, .completeFileProtection])
            share(file) { try? FileManager.default.removeItem(at: folder) }
        } catch {
            try? FileManager.default.removeItem(at: folder)
            status("Не удалось сохранить WAV")
        }
    }

    private func share(_ item: Any, cleanup: @escaping () -> Void = {}) {
        guard presentedViewController == nil else { cleanup(); return }
        let sheet = UIActivityViewController(activityItems: [item], applicationActivities: nil)
        sheet.popoverPresentationController?.sourceView = view
        sheet.popoverPresentationController?.sourceRect =
            CGRect(x: view.bounds.midX, y: view.bounds.maxY - 80, width: 1, height: 1)
        sheet.completionWithItemsHandler = { [weak self] _, _, _, error in
            cleanup()
            if error != nil { self?.status("Не удалось поделиться") }
        }
        present(sheet, animated: true)
    }
}
