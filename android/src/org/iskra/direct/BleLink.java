package org.iskra.direct;

import android.annotation.SuppressLint;
import android.content.Context;
import android.bluetooth.*;
import android.bluetooth.le.*;
import android.location.LocationManager;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.ParcelUuid;
import android.os.SystemClock;
import android.provider.Settings;
import java.io.ByteArrayOutputStream;
import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.StandardCharsets;
import java.util.*;

/**
 * Direct BLE channel. Both roles are useful: some Android radios can only scan.
 * The activity owns runtime permissions. All mutable state belongs to the main thread.
 * Peer handles identify transient channels, never identities or trusted devices.
 */
@SuppressLint("MissingPermission")
@SuppressWarnings("deprecation")
public final class BleLink {
    public interface Listener {
        void up(String peer);
        void down(String peer);
        void data(String peer, String data);
        void status(String message);
    }

    private static final UUID SERVICE = UUID.fromString("27312c80-1427-467c-866b-1e85a8e8ed76");
    private static final UUID RX = UUID.fromString("27312c81-1427-467c-866b-1e85a8e8ed76");
    private static final UUID TX = UUID.fromString("27312c82-1427-467c-866b-1e85a8e8ed76");
    private static final UUID CCC = UUID.fromString("00002902-0000-1000-8000-00805f9b34fb");
    private static final int OK = BluetoothGatt.GATT_SUCCESS;
    private static final int INVALID = BluetoothGatt.GATT_REQUEST_NOT_SUPPORTED;
    private static final int MAX_INBOUND = 4;
    private static final int BACKOFF = 5000;

    // One GATT operation carries one fragment. Sequence starts at 0 and wraps every
    // 64 fragments. Byte boundaries may bisect UTF-8 characters. See BleLink.swift.
    static final class Frames {
        static final int LIMIT = 4096;
        private final ArrayDeque<byte[]> queue = new ArrayDeque<>();
        private int queued, position, sequence;
        private ByteArrayOutputStream partial;
        private int expected;

        boolean offer(String message) {
            if (message == null || message.isEmpty() || message.length() > LIMIT) return false;
            byte[] data = message.getBytes(StandardCharsets.UTF_8);
            if (data.length > LIMIT || queue.size() >= 128 || queued + data.length > 32768) return false;
            queue.add(data);
            queued += data.length;
            return true;
        }

        // Called only when no operation is outstanding. A failed operation closes
        // the channel; a sender may retry on a subsequent link.
        byte[] next(int mtu) {
            byte[] data = queue.peek();
            if (data == null) return null;
            int len = Math.min(data.length - position, Math.min(508, Math.max(19, mtu - 4)));
            byte[] fragment = new byte[len + 1];
            System.arraycopy(data, position, fragment, 1, len);
            boolean end = position + len == data.length;
            fragment[0] = (byte) ((position == 0 ? 128 : 0) | (end ? 64 : 0) | sequence);
            position += len;
            sequence = (sequence + 1) & 63;
            if (end) {
                queue.remove();
                queued -= data.length;
                position = sequence = 0;
            }
            return fragment;
        }

        String accept(byte[] fragment) {
            if (fragment == null || fragment.length < 2 || fragment.length > 509) {
                partial = null;
                return null;
            }
            int header = fragment[0] & 255;
            if ((header & 128) != 0) {
                expected = 0;
                partial = new ByteArrayOutputStream();
            }
            if (partial == null || (header & 63) != expected ||
                    partial.size() + fragment.length - 1 > LIMIT) {
                partial = null;
                return null;
            }
            expected = (expected + 1) & 63;
            partial.write(fragment, 1, fragment.length - 1);
            if ((header & 64) == 0) return null;
            byte[] complete = partial.toByteArray();
            partial = null;
            try {
                return StandardCharsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(complete)).toString();
            } catch (CharacterCodingException e) {
                return null;
            }
        }
    }

    private final Context context;
    private final Listener listener;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final Map<String, Session> links = new HashMap<>();
    private final Map<BluetoothDevice, Session> inbound = new HashMap<>();
    private final Map<BluetoothDevice, Integer> mtus = new HashMap<>();
    private final Map<BluetoothDevice, Candidate> candidates = new HashMap<>();
    private Session outbound;
    private ScanCallback scan;
    private BluetoothLeScanner scanner;
    private BluetoothLeAdvertiser advertiser;
    private AdvertiseCallback advertising;
    private Server server;
    private boolean running;
    private long nextStart;
    private long serial;
    private String previousStatus;

    public BleLink(Context context, Listener listener) {
        this.context = context.getApplicationContext();
        this.listener = listener;
    }

    private static long now() { return SystemClock.elapsedRealtime(); }

    private void status(String message) {
        if (message.equals(previousStatus)) return;
        previousStatus = message;
        listener.status(message);
    }

    public void start() {
        if (running) return;
        running = true;
        previousStatus = null;
        nextStart = 0;
        tick.run();
    }

    public void stop() {
        running = false;
        main.removeCallbacksAndMessages(null);
        release();
    }

    public void send(String peer, String data) {
        Session session = links.get(peer);
        if (session == null) return;
        if (session.frames.offer(data)) session.pump();
        else status("Bluetooth · превышен размер пакета или очереди");
    }

    private void release() {
        if (outbound != null) outbound.close();
        for (Session s : new ArrayList<>(inbound.values())) s.close();
        if (scanner != null && scan != null) {
            try { scanner.stopScan(scan); } catch (RuntimeException ignored) {}
        }
        if (advertiser != null && advertising != null) {
            try { advertiser.stopAdvertising(advertising); } catch (RuntimeException ignored) {}
        }
        if (server != null && server.gatt != null) {
            try { server.gatt.close(); } catch (RuntimeException ignored) {}
        }
        scanner = null;
        scan = null;
        server = null;
        advertiser = null;
        advertising = null;
        candidates.clear();
        mtus.clear();
    }

    private final Runnable tick = new Runnable() {
        @Override public void run() {
            if (!running) return;
            try {
                BluetoothManager manager = context.getSystemService(BluetoothManager.class);
                BluetoothAdapter adapter = manager == null ? null : manager.getAdapter();
                if (adapter == null || !adapter.isEnabled()) {
                    if (scan != null) release();
                    status(adapter == null ? "Bluetooth недоступен" : "Включите Bluetooth");
                } else if (scan == null && now() >= nextStart) {
                    begin(manager, adapter);
                } else if (scan != null) {
                    rotate();
                }
            } catch (RuntimeException e) {
                release();
                nextStart = now() + 30000;
                status("Проверьте Bluetooth и разрешения приложения");
            }
            if (running) main.postDelayed(this, 1000);
        }
    };

    private static final class Candidate {
        long seen;
        long tried;
    }

    private void rotate() {
        long time = now();
        if (outbound != null && outbound.expired(time)) outbound.close();
        for (Session s : new ArrayList<>(inbound.values())) {
            if (s.expired(time)) s.close();
        }
        // Never let one persistent neighbour block encounters with new phones.
        BluetoothDevice choice = null;
        long oldest = Long.MAX_VALUE;
        Iterator<Map.Entry<BluetoothDevice, Candidate>> it = candidates.entrySet().iterator();
        while (it.hasNext()) {
            Map.Entry<BluetoothDevice, Candidate> entry = it.next();
            Candidate c = entry.getValue();
            if (time - c.seen > 30000) { it.remove(); continue; }
            if (time - c.seen > 7000 || time - c.tried < BACKOFF || inbound.containsKey(entry.getKey()))
                continue;
            if (c.tried < oldest) {
                oldest = c.tried;
                choice = entry.getKey();
            }
        }
        if (outbound == null && choice != null) {
            candidates.get(choice).tried = time;
            outbound = new Session(choice, true);
            outbound.connect();
        }
    }

    private void begin(BluetoothManager manager, BluetoothAdapter adapter) {
        scanner = adapter.getBluetoothLeScanner();
        if (scanner == null) throw new IllegalStateException();
        scan = new ScanCallback() {
            @Override public void onScanResult(int type, ScanResult result) {
                main.post(() -> {
                    if (this != scan) return;
                    BluetoothDevice device = result.getDevice();
                    Candidate c = candidates.get(device);
                    if (c == null) {
                        if (candidates.size() >= 128) return;
                        c = new Candidate();
                        candidates.put(device, c);
                    }
                    c.seen = now();
                });
            }
            @Override public void onScanFailed(int code) {
                main.post(() -> {
                    if (this != scan) return;
                    release();
                    nextStart = now() + 30000;
                    status("Bluetooth · поиск приостановлен на 30 с");
                });
            }
        };
        scanner.startScan(Collections.singletonList(new ScanFilter.Builder()
                        .setServiceUuid(new ParcelUuid(SERVICE)).build()),
                new ScanSettings.Builder().setScanMode(ScanSettings.SCAN_MODE_BALANCED).build(), scan);
        // Legacy Android suppresses BLE scan results when the system location
        // switch is off. Advertising may still work. Never read coordinates.
        if (Build.VERSION.SDK_INT <= 30 && !legacyScanEnabled()) {
            status("Для поиска по Bluetooth включите геолокацию в настройках Android");
        } else {
            status("Bluetooth · поиск рядом");
        }
        try {
            advertiser = adapter.getBluetoothLeAdvertiser();
            if (advertiser != null) {
                server = new Server();
                server.gatt = manager.openGattServer(context, server);
                if (server.gatt != null && server.register()) return;
            }
        } catch (RuntimeException ignored) {}
        status("Bluetooth · только поиск");
    }

    private boolean legacyScanEnabled() {
        if (Build.VERSION.SDK_INT >= 28) {
            LocationManager location = context.getSystemService(LocationManager.class);
            return location == null || location.isLocationEnabled();
        }
        return Settings.Secure.getInt(context.getContentResolver(), Settings.Secure.LOCATION_MODE, -1)
                != Settings.Secure.LOCATION_MODE_OFF;
    }

    private void advertise() {
        advertising = new AdvertiseCallback() {
            @Override public void onStartFailure(int code) {
                main.post(() -> {
                    if (this == advertising) status("Bluetooth · только поиск");
                });
            }
        };
        try {
            advertiser.startAdvertising(new AdvertiseSettings.Builder()
                            .setAdvertiseMode(AdvertiseSettings.ADVERTISE_MODE_BALANCED)
                            .setConnectable(true).build(),
                    new AdvertiseData.Builder().addServiceUuid(new ParcelUuid(SERVICE)).build(), advertising);
        } catch (RuntimeException e) {
            status("Bluetooth · только поиск");
        }
    }

    private final class Session extends BluetoothGattCallback {
        final String peer = "ble:" + (++serial);
        final BluetoothDevice device;
        final boolean central;
        final Frames frames = new Frames();
        final long born = now();
        long active = born;
        int mtu = 23;
        BluetoothGatt client;
        BluetoothGattCharacteristic rx;
        boolean busy, closed, discovering, ready;

        boolean expired(long time) {
            if (!ready) return time - born > 15000;
            // Centrals rotate. A Web Bluetooth central may need another picker gesture
            // if we disconnect it, so let inbound peers keep an active connection.
            if (!central) return time - active > 600000;
            return time - born >= 60000 || time - active > 45000;
        }

        Session(BluetoothDevice device, boolean central) {
            this.device = device;
            this.central = central;
        }

        void connect() {
            try {
                client = device.connectGatt(context, false, this, BluetoothDevice.TRANSPORT_LE);
                if (client == null) close();
            } catch (RuntimeException e) { close(); }
        }

        void open() {
            if (closed || ready) return;
            active = now();
            ready = true;
            links.put(peer, this);
            listener.up(peer);
        }

        void close() {
            if (closed) return;
            closed = true;
            links.remove(peer);
            Candidate c = candidates.get(device);
            if (c != null) c.tried = now();
            if (central) {
                outbound = null;
                if (client != null) {
                    try { client.disconnect(); } catch (RuntimeException ignored) {}
                    try { client.close(); } catch (RuntimeException ignored) {}
                }
            } else {
                inbound.remove(device);
                mtus.remove(device);
                try { server.gatt.cancelConnection(device); } catch (RuntimeException ignored) {}
            }
            if (ready) listener.down(peer);
        }

        void receive(byte[] value) {
            if (!ready || closed) return;
            String message = frames.accept(value);
            if (message != null) {
                active = now();
                listener.data(peer, message);
            }
        }

        void pump() {
            if (!ready || busy || closed) return;
            byte[] value = frames.next(mtu);
            if (value == null) return;
            busy = true;
            try {
                boolean submitted;
                if (central) {
                    if (Build.VERSION.SDK_INT >= 33) {
                        submitted = client.writeCharacteristic(rx, value,
                                BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT) == OK;
                    } else {
                        rx.setValue(value);
                        submitted = client.writeCharacteristic(rx);
                    }
                } else {
                    if (Build.VERSION.SDK_INT >= 33) {
                        submitted = server.gatt.notifyCharacteristicChanged(device, server.tx, false, value) == OK;
                    } else {
                        server.tx.setValue(value);
                        submitted = server.gatt.notifyCharacteristicChanged(device, server.tx, false);
                    }
                }
                if (!submitted) close();
            } catch (RuntimeException e) { close(); }
        }

        void complete(int code) {
            if (closed) return;
            if (code != OK) { close(); return; }
            active = now();
            busy = false;
            pump();
        }

        void post(Runnable action) {
            main.post(() -> {
                if (closed) return;
                try { action.run(); } catch (RuntimeException e) { close(); }
            });
        }

        @Override public void onConnectionStateChange(BluetoothGatt g, int code, int state) {
            post(() -> {
                if (code != OK || state == BluetoothProfile.STATE_DISCONNECTED) { close(); return; }
                if (state != BluetoothProfile.STATE_CONNECTED) return;
                active = now();
                if (!g.requestMtu(247)) discover();
                else main.postDelayed(() -> post(this::discover), 3000);
            });
        }

        private void discover() {
            if (discovering) return;
            discovering = true;
            if (!client.discoverServices()) close();
        }

        @Override public void onMtuChanged(BluetoothGatt g, int size, int code) {
            post(() -> {
                if (code == OK) mtu = size;
                discover();
            });
        }

        @Override public void onServicesDiscovered(BluetoothGatt g, int code) {
            post(() -> {
                BluetoothGattService service = g.getService(SERVICE);
                if (code != OK || service == null) { close(); return; }
                rx = service.getCharacteristic(RX);
                BluetoothGattCharacteristic tx = service.getCharacteristic(TX);
                BluetoothGattDescriptor ccc = tx == null ? null : tx.getDescriptor(CCC);
                if (rx == null || ccc == null || !g.setCharacteristicNotification(tx, true)) {
                    close();
                    return;
                }
                rx.setWriteType(BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT);
                byte[] enable = BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE;
                if (Build.VERSION.SDK_INT >= 33) {
                    if (g.writeDescriptor(ccc, enable) != OK) close();
                } else {
                    ccc.setValue(enable);
                    if (!g.writeDescriptor(ccc)) close();
                }
            });
        }

        @Override public void onDescriptorWrite(BluetoothGatt g, BluetoothGattDescriptor d, int code) {
            post(() -> { if (code == OK && CCC.equals(d.getUuid())) open(); else close(); });
        }

        @Override public void onCharacteristicWrite(BluetoothGatt g, BluetoothGattCharacteristic c, int code) {
            post(() -> complete(code));
        }

        @Override public void onCharacteristicChanged(BluetoothGatt g, BluetoothGattCharacteristic c, byte[] bytes) {
            if (TX.equals(c.getUuid())) post(() -> receive(bytes));
        }

        @Override public void onCharacteristicChanged(BluetoothGatt g, BluetoothGattCharacteristic c) {
            byte[] value = c.getValue();
            if (value != null) onCharacteristicChanged(g, c, value.clone());
        }
    }

    private final class Server extends BluetoothGattServerCallback {
        BluetoothGattServer gatt;
        final BluetoothGattCharacteristic tx = new BluetoothGattCharacteristic(TX,
                BluetoothGattCharacteristic.PROPERTY_NOTIFY, 0);

        boolean register() {
            BluetoothGattService service = new BluetoothGattService(SERVICE, BluetoothGattService.SERVICE_TYPE_PRIMARY);
            tx.addDescriptor(new BluetoothGattDescriptor(CCC, BluetoothGattDescriptor.PERMISSION_READ |
                    BluetoothGattDescriptor.PERMISSION_WRITE));
            service.addCharacteristic(tx);
            service.addCharacteristic(new BluetoothGattCharacteristic(RX, BluetoothGattCharacteristic.PROPERTY_WRITE,
                    BluetoothGattCharacteristic.PERMISSION_WRITE));
            return gatt.addService(service);
        }

        void post(Runnable action) {
            main.post(() -> {
                if (this != server) return;
                try { action.run(); } catch (RuntimeException e) { status("Ошибка Bluetooth"); }
            });
        }

        @Override public void onServiceAdded(int code, BluetoothGattService service) {
            post(() -> {
                if (code == OK) advertise();
                else status("Bluetooth · только поиск");
            });
        }

        @Override public void onConnectionStateChange(BluetoothDevice device, int code, int state) {
            post(() -> {
                if (code != OK || state == BluetoothProfile.STATE_DISCONNECTED) {
                    mtus.remove(device);
                    Session s = inbound.get(device);
                    if (s != null) s.close();
                }
            });
        }

        @Override public void onMtuChanged(BluetoothDevice device, int size) {
            post(() -> {
                mtus.put(device, size);
                Session s = inbound.get(device);
                if (s != null) s.mtu = size;
            });
        }

        @Override public void onDescriptorReadRequest(BluetoothDevice device, int id, int offset,
                                                      BluetoothGattDescriptor d) {
            post(() -> {
                byte[] state = inbound.containsKey(device) ? BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE :
                        BluetoothGattDescriptor.DISABLE_NOTIFICATION_VALUE;
                if (offset < 0 || offset > state.length || !CCC.equals(d.getUuid()))
                    gatt.sendResponse(device, id, INVALID, 0, null);
                else gatt.sendResponse(device, id, OK, offset, Arrays.copyOfRange(state, offset, state.length));
            });
        }

        @Override public void onDescriptorWriteRequest(BluetoothDevice device, int id, BluetoothGattDescriptor d,
                boolean prepared, boolean respond, int offset, byte[] value) {
            post(() -> {
                Session old = inbound.get(device);
                boolean enable = Arrays.equals(value, BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE);
                boolean disable = Arrays.equals(value, BluetoothGattDescriptor.DISABLE_NOTIFICATION_VALUE);
                boolean valid = !prepared && offset == 0 && CCC.equals(d.getUuid()) &&
                        (disable || (enable && (old != null || inbound.size() < MAX_INBOUND)));
                if (respond && !gatt.sendResponse(device, id, valid ? OK : INVALID, 0, null)) return;
                if (!valid) return;
                if (disable && old != null) old.close();
                if (enable && old == null) {
                    Session s = new Session(device, false);
                    s.mtu = mtus.getOrDefault(device, 23);
                    inbound.put(device, s);
                    s.open();
                }
            });
        }

        @Override public void onCharacteristicWriteRequest(BluetoothDevice device, int id,
                BluetoothGattCharacteristic c, boolean prepared, boolean respond, int offset, byte[] value) {
            post(() -> {
                Session s = inbound.get(device);
                boolean valid = s != null && !prepared && offset == 0 && RX.equals(c.getUuid());
                if (respond) gatt.sendResponse(device, id, valid ? OK : INVALID, 0, null);
                if (valid) s.receive(value);
            });
        }

        @Override public void onExecuteWrite(BluetoothDevice device, int id, boolean execute) {
            post(() -> gatt.sendResponse(device, id, INVALID, 0, null));
        }

        @Override public void onNotificationSent(BluetoothDevice device, int code) {
            post(() -> {
                Session s = inbound.get(device);
                if (s != null) s.complete(code);
            });
        }
    }
}
