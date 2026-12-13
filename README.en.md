# Iskra Mesh

[Русский](README.md) · [Experimental release 0.2](https://github.com/Anatoliy031/iskra-mesh/releases/tag/v0.2)

Iskra lets two paired phones exchange text without internet access, a SIM card or a messaging server. A third device can volunteer to carry encrypted packets. It can meet the sender in the morning and the recipient in the afternoon. An encrypted receipt needs a route back. Without a chain of encounters the message may never arrive.

The interface is in Russian. This experimental build supports one conversation per device and queues packets for up to seven days. It has not been independently audited. Do not rely on it for emergencies or sensitive conversations.

## Try it

- **Android 8 or later** — [test APK](https://raw.githubusercontent.com/Anatoliy031/iskra-mesh/8fba463d95704bce83de2c4bd2fbfca7125f1db6/v0.2/Iskra-0.2.apk) and [checksums](https://raw.githubusercontent.com/Anatoliy031/iskra-mesh/8fba463d95704bce83de2c4bd2fbfca7125f1db6/v0.2/SHA256SUMS). Use an up-to-date Android System WebView.
- **iPhone** — the [iOS 16+ project](ios/) needs a Mac, Xcode 15 or later and Apple signing. Open the full checkout and select your team in Signing & Capabilities. No signed iOS build is available.
- **Web** — serve the contents of `web/` on a trusted, isolated HTTPS origin. Open the app online once and test offline launch before pairing. Safari supports sound and QR transfers with the app in the foreground. You can also try the [single HTML file inside the ZIP](https://github.com/Anatoliy031/iskra-mesh/archive/8fba463d95704bce83de2c4bd2fbfca7125f1db6.zip) in a browser with local storage enabled.

1. Choose **Создать пару** on one phone and **Подключиться по коду** on the other. Scan the pairing code in private. Anyone with this secret can read and forge messages.
2. Enable nearby discovery on both devices. For a third relay phone, choose **Сеть** and enable **Перенос чужой почты**. Never share the pairing code with a relay.
3. Keep the receiver's search off until the relay has collected a packet. Stop discovery on the sender and enable it on the receiver. Deliver the receipt by reversing the encounters. **Доставлено** means the paired device acknowledged the message.

Android uses a foreground service for Bluetooth LE and local TCP. On iOS only Bluetooth events can trigger background exchanges. Power management, force quit and long gaps between encounters can prevent delivery. A relay can observe packet sizes and timing. Chat history and the pair secret are kept in local storage without an extra password.

## Verification

Run the following checks from the repository root with Node.js 24 and Python 3.

```sh
node --test --test-isolation=none tests/*.test.js
python3 android/tests/delivery_lifecycle.py
python3 ios/tests/background.py
```

The relay service was tested over local TCP with two simulated endpoints on a single locked Android 13 emulator. Its WebView 101 renderer crashed during UI testing. The UI was tested separately in Chromium. Physical radio tests and a signed iPhone build are still pending.

The [Russian manual](GUIDE.ru.md) covers build requirements, test methods and dependency licenses. To share test results, open a [field report](https://github.com/Anatoliy031/iskra-mesh/issues/new?template=field-test.md) with the OS version, transport, screen state and outcome. Leave out personal messages, secret codes and identifying details.

## Rights and authenticity

© 2026 [Anatoliy031](https://github.com/Anatoliy031). All rights reserved in protected original contributions. Personal, non-commercial builds, installs and tests are permitted. See [terms of use](LICENSE.md) and [third-party notices](THIRD_PARTY_NOTICES.md).

[Download the test package](https://github.com/Anatoliy031/iskra-mesh/archive/8fba463d95704bce83de2c4bd2fbfca7125f1db6.zip) · [Verify the signed checksums](https://github.com/Anatoliy031/iskra-mesh/tree/8fba463d95704bce83de2c4bd2fbfca7125f1db6)
