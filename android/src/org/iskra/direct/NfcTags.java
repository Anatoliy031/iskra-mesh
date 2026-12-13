package org.iskra.direct;

import android.app.Activity;
import android.nfc.FormatException;
import android.nfc.NdefMessage;
import android.nfc.NdefRecord;
import android.nfc.NfcAdapter;
import android.nfc.Tag;
import android.nfc.tech.Ndef;
import android.os.Handler;
import android.os.Looper;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.Base64;
import java.util.concurrent.atomic.AtomicBoolean;

/** One deliberate read or write of a physical NDEF tag. No background dispatch or formatting. */
final class NfcTags {
    interface Listener { void emit(String type, String data); }

    private final Activity host;
    private final Listener listener;
    private final Handler ui = new Handler(Looper.getMainLooper());
    private final NfcAdapter adapter;
    private volatile Operation active;

    NfcTags(Activity host, Listener listener) {
        this.host = host;
        this.listener = listener;
        NfcAdapter found;
        try { found = NfcAdapter.getDefaultAdapter(host); }
        catch (RuntimeException unavailable) { found = null; }
        adapter = found;
    }

    boolean available() { return adapter != null; }

    private void error(String message) { listener.emit("status", "NFC · " + message); }

    void start(String outgoing) {
        stop();
        if (adapter == null) { error("Нет поддержки NFC"); return; }
        if (outgoing != null && !valid(outgoing)) { error("Неверный пакет «Искры»"); return; }
        try {
            if (!adapter.isEnabled()) { error("Включите NFC в настройках телефона"); return; }
            Operation op = new Operation(outgoing);
            active = op;
            int flags = NfcAdapter.FLAG_READER_NFC_A | NfcAdapter.FLAG_READER_NFC_B
                | NfcAdapter.FLAG_READER_NFC_F | NfcAdapter.FLAG_READER_NFC_V
                | NfcAdapter.FLAG_READER_NO_PLATFORM_SOUNDS;
            adapter.enableReaderMode(host, op, flags, null);
            ui.postDelayed(op.timeout, 45_000);
        } catch (RuntimeException e) {
            stop();
            error("Не удалось включить чтение меток");
        }
    }

    void stop() {
        Operation op = active;
        if (op == null) return;
        active = null;
        ui.removeCallbacks(op.timeout);
        try { adapter.disableReaderMode(host); } catch (RuntimeException ignored) { }
    }

    // Same packet shape as protocol.js. Decryption and authentication happen there.
    static boolean valid(String text) {
        if (text == null || text.length() < 50 || text.length() > 688 || !text.startsWith("IM1."))
            return false;
        String body = text.substring(4);
        try {
            byte[] binary = Base64.getUrlDecoder().decode(body);
            return binary.length >= 34 && binary.length <= 513
                && body.equals(Base64.getUrlEncoder().withoutPadding().encodeToString(binary));
        } catch (IllegalArgumentException e) {
            return false;
        }
    }

    // null means protected data; empty string means blank; otherwise one Iskra text record.
    static String classify(int count, int tnf, byte[] id, byte[] type, byte[] payload) {
        if (count != 1 || id.length != 0) return null;
        if (tnf == NdefRecord.TNF_EMPTY && type.length == 0 && payload.length == 0) return "";
        if (tnf != NdefRecord.TNF_WELL_KNOWN || type.length != 1 || type[0] != 'T'
                || payload.length == 0 || payload.length > 752 || (payload[0] & 0xc0) != 0)
            return null;
        int language = payload[0] & 63;
        if (1 + language >= payload.length) return null;
        String locale = new String(payload, 1, language, StandardCharsets.US_ASCII);
        if (!locale.matches("[a-zA-Z]{2,3}(-[a-zA-Z0-9]{1,8})*")) return null;
        String text = new String(payload, 1 + language, payload.length - 1 - language,
            StandardCharsets.US_ASCII);
        return valid(text) ? text : null;
    }

    private static String contents(NdefMessage message) {
        if (message == null) return ""; // Formatted but no message on the tag.
        NdefRecord[] items = message.getRecords();
        if (items.length != 1) return null;
        NdefRecord r = items[0];
        return classify(items.length, r.getTnf(), r.getId(), r.getType(), r.getPayload());
    }

    private final class Operation implements NfcAdapter.ReaderCallback {
        final String outgoing;
        final AtomicBoolean claimed = new AtomicBoolean();
        final Runnable timeout = () -> fail("Время ожидания истекло");

        Operation(String outgoing) { this.outgoing = outgoing; }

        void fail(String why) { finish("status", "NFC · " + why); }

        void finish(String type, String data) {
            ui.post(() -> {
                if (active != this) return;
                stop();
                listener.emit(type, data);
            });
        }

        // NFC callbacks run on a Binder thread. Only the first tag consumes this request.
        @Override public void onTagDiscovered(Tag tag) {
            if (active != this || !claimed.compareAndSet(false, true)) return;
            try (Ndef ndef = Ndef.get(tag)) {
                if (ndef == null) { fail("Нужна метка с разметкой NDEF"); return; }
                ndef.connect();
                String current = contents(ndef.getNdefMessage());
                if (outgoing == null) {
                    if (current == null) fail("На метке нет пакета «Искры»");
                    else if (current.isEmpty()) fail("Метка пуста");
                    else finish("nfc", current);
                    return;
                }
                // Refuse to overwrite any other record, record ID or additional record.
                if (current == null || !current.equals(contents(ndef.getCachedNdefMessage()))) {
                    fail("Метка занята другими данными или изменилась. Запись отменена");
                    return;
                }
                if (!ndef.isWritable()) { fail("Метка защищена от записи"); return; }
                NdefMessage packet = new NdefMessage(NdefRecord.createTextRecord("en", outgoing));
                int needed = packet.getByteArrayLength();
                if (needed > ndef.getMaxSize()) {
                    fail("Нужно " + needed + " байт, доступно " + ndef.getMaxSize());
                    return;
                }
                if (active != this) return;
                ndef.writeNdefMessage(packet);
                if (outgoing.equals(contents(ndef.getNdefMessage()))) finish("nfcDone", null);
                else fail("Не удалось подтвердить запись. Проверьте метку");
            } catch (IOException | FormatException | RuntimeException e) {
                fail("Не удалось проверить метку. Удерживайте телефон рядом до завершения");
            }
        }
    }
}
