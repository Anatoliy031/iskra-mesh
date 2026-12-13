import UIKit
import AVFoundation

final class QRScanner: UIViewController, AVCaptureMetadataOutputObjectsDelegate {
    var onScan: ((String) -> Void)?
    var onError: ((String) -> Void)?
    private let camera = AVCaptureSession()
    private lazy var preview = AVCaptureVideoPreviewLayer(session: camera)
    private let queue = DispatchQueue(label: "org.iskra.direct.camera", qos: .userInitiated)
    private var finished = false

    override var preferredStatusBarStyle: UIStatusBarStyle { .lightContent }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .black
        preview.videoGravity = .resizeAspectFill
        view.layer.addSublayer(preview)
        let close = UIButton(type: .system)
        close.setTitle("Закрыть", for: .normal)
        close.setTitleColor(.white, for: .normal)
        close.backgroundColor = UIColor.black.withAlphaComponent(0.7)
        close.layer.cornerRadius = 21
        close.addTarget(self, action: #selector(cancel), for: .touchUpInside)
        let label = UILabel()
        label.text = "Наведите камеру на QR-код"
        label.textAlignment = .center
        label.textColor = .white
        label.font = .preferredFont(forTextStyle: .headline)
        label.adjustsFontSizeToFitWidth = true
        label.backgroundColor = UIColor.black.withAlphaComponent(0.7)
        label.layer.cornerRadius = 18
        label.clipsToBounds = true
        for item in [close, label] {
            item.translatesAutoresizingMaskIntoConstraints = false
            view.addSubview(item)
        }
        let area = view.safeAreaLayoutGuide
        NSLayoutConstraint.activate([
            close.trailingAnchor.constraint(equalTo: area.trailingAnchor, constant: -16),
            close.topAnchor.constraint(equalTo: area.topAnchor, constant: 12),
            close.heightAnchor.constraint(equalToConstant: 44),
            close.widthAnchor.constraint(equalToConstant: 100),
            label.bottomAnchor.constraint(equalTo: area.bottomAnchor, constant: -28),
            label.centerXAnchor.constraint(equalTo: area.centerXAnchor),
            label.widthAnchor.constraint(equalTo: area.widthAnchor, multiplier: 0.9),
            label.heightAnchor.constraint(equalToConstant: 56)
        ])
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        preview.frame = view.bounds
        if let orientation = view.window?.windowScene?.interfaceOrientation,
           let video = AVCaptureVideoOrientation(rawValue: orientation.rawValue),
           let connection = preview.connection, connection.isVideoOrientationSupported {
            connection.videoOrientation = video
        }
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        AVCaptureDevice.requestAccess(for: .video) { [weak self] allowed in
            DispatchQueue.main.async {
                guard let self = self, !self.finished else { return }
                if !allowed {
                    self.finish(error: "Разрешите «ИСКРЕ» доступ к камере в настройках iPhone")
                    return
                }
                self.queue.async { self.configure() }
            }
        }
    }

    private func configure() {
        let output = AVCaptureMetadataOutput()
        guard let device = AVCaptureDevice.default(for: .video),
              let input = try? AVCaptureDeviceInput(device: device),
              camera.canAddInput(input) else { failCamera(); return }
        camera.addInput(input)
        guard camera.canAddOutput(output) else { failCamera(); return }
        camera.addOutput(output)
        guard output.availableMetadataObjectTypes.contains(.qr) else { failCamera(); return }
        output.setMetadataObjectsDelegate(self, queue: .main)
        output.metadataObjectTypes = [.qr]
        camera.startRunning()
        DispatchQueue.main.async { [weak self] in self?.view.setNeedsLayout() }
    }

    private func failCamera() {
        DispatchQueue.main.async { [weak self] in self?.finish(error: "Камера недоступна") }
    }

    func metadataOutput(_ output: AVCaptureMetadataOutput, didOutput objects: [AVMetadataObject],
                        from connection: AVCaptureConnection) {
        guard let qr = objects.first as? AVMetadataMachineReadableCodeObject,
              let value = qr.stringValue else { return }
        finish(value: value)
    }

    @objc private func cancel() { finish() }

    func stopCapture() { finish() }

    private func finish(value: String? = nil, error: String? = nil) {
        guard !finished else { return }
        finished = true
        queue.async { [camera] in camera.stopRunning() }
        dismiss(animated: true) { [onScan, onError] in
            if let value = value { onScan?(value) }
            if let error = error { onError?(error) }
        }
    }
}
