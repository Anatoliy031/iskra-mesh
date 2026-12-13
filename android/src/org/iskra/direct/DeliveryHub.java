package org.iskra.direct;

import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.os.SystemClock;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.Set;

/**
 * One set of radio sessions per process. UI, service, headless engine and all
 * transport callbacks are serialized on the main looper. No WebView is retained
 * while the UI is hidden, including when a task is swiped away.
 */
final class DeliveryHub implements BleLink.Listener, LanLink.Listener {
    interface UI { void event(String type, String peer, String data); }
    static final String[] BT_PERMISSIONS = Build.VERSION.SDK_INT >= 31 ?
        new String[] { Manifest.permission.BLUETOOTH_SCAN, Manifest.permission.BLUETOOTH_ADVERTISE,
            Manifest.permission.BLUETOOTH_CONNECT } :
        new String[] { Manifest.permission.ACCESS_FINE_LOCATION };
    private static final String PREFS = "delivery";
    private static DeliveryHub instance;

    static DeliveryHub get(Context context) {
        if (instance == null) instance = new DeliveryHub(context.getApplicationContext());
        return instance;
    }

    static boolean requested(Context context) {
        SharedPreferences p = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        return p.getBoolean("enabled", false) && p.getBoolean("allowed", true);
    }

    private final Context app;
    private final SharedPreferences prefs;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final BleLink ble;
    private final LanLink lan;
    private final Set<String> peers = new HashSet<>();
    private BackgroundEngine engine;
    private DeliveryService service;
    private UI ui;
    private boolean starting, running, headless, awaitingAck, failed;
    private String problem = "";
    private PowerManager.WakeLock transfer;
    private long nextWake;

    private DeliveryHub(Context context) {
        app = context;
        prefs = app.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        ble = new BleLink(app, this);
        lan = new LanLink(app, this);
        try {
            engine = BackgroundEngine.get(app);
        } catch (RuntimeException unavailable) {
            problem = "Не удалось открыть хранилище фоновой доставки";
        }
    }

    boolean allowed() { return prefs.getBoolean("allowed", true); }
    boolean enabled() { return prefs.getBoolean("enabled", false); }
    boolean owns(UI client) { return client == ui; }

    private boolean available() {
        if (failed || engine == null) return false;
        try { return engine.available(); }
        catch (RuntimeException error) { failEngine(); return false; }
    }

    /** Important ordering: suspend the headless owner; deliver its checkpoint
     * before any new radio events; reject stale writes until the UI commits it. */
    void attach(UI client) {
        if (ui == client) return;
        endBackground();
        ui = client;
        awaitingAck = false;
        try {
            // Even after a failed transfer a previously saved checkpoint may
            // still be dirty. Recover that before allowing new WebView writes.
            if (engine != null && engine.available() && engine.dirty()) {
                awaitingAck = true;
                client.event("bgState", null, engine.snapshot());
            }
        } catch (RuntimeException error) { failEngine(); }
        if (!awaitingAck) client.event("bgResume", null, null);
        report();
        if (!awaitingAck) replay();
        update(true);
    }

    void detach(UI client) {
        if (ui != client) return;
        if (!awaitingAck) for (String p : new ArrayList<>(peers)) client.event("down", p, null);
        ui = null;
        awaitingAck = false;
        update(false);
    }

    void acknowledge() {
        if (!awaitingAck || engine == null || ui == null) return;
        try {
            engine.ack();
            awaitingAck = false;
            if (failed) { failed = false; problem = ""; }
            replay();
            update(true);
        } catch (RuntimeException error) { failEngine(); }
    }

    void replace(String snapshot) {
        if (ui == null || awaitingAck || engine == null) return;
        try {
            boolean recover = failed;
            engine.replace(snapshot);
            failed = false;
            if (recover) problem = "";
            if (recover || (service == null && !starting && enabled() && allowed() && problem.isEmpty()))
                update(true);
        } catch (RuntimeException error) { failEngine(); }
    }

    void clear() {
        stop();
        if (engine != null) {
            try {
                engine.clear();
                awaitingAck = false;
                failed = false;
                problem = "";
            } catch (RuntimeException error) { failEngine(); }
        }
        report();
    }

    private void replay() {
        if (ui != null && !awaitingAck && enabled())
            for (String p : new ArrayList<>(peers)) ui.event("up", p, null);
    }

    void start() {
        prefs.edit().putBoolean("enabled", true).putBoolean("stopped", false).apply();
        update(true);
    }

    void background(boolean on) {
        prefs.edit().putBoolean("allowed", on).apply();
        update(true);
    }

    void stop() {
        // Persist the user's stop even if no Activity is alive to update its localStorage.
        prefs.edit().putBoolean("enabled", false).putBoolean("stopped", true).apply();
        update(false);
    }

    private void report() {
        if (ui == null) return;
        String detail = problem;
        if (enabled() && allowed() && detail.isEmpty()) {
            if (service != null && !DeliveryService.notificationsVisible(app))
                detail = "Служба работает. Чтобы видеть уведомление, разрешите его в настройках Android.";
            else if (starting) detail = "Запускается служба доставки…";
            else if (Build.VERSION.SDK_INT == 29 || Build.VERSION.SDK_INT == 30)
                detail = "На Android 10 и 11 фоновый поиск Bluetooth может быть ограничен.";
        }
        try {
            ui.event("bgStatus", null, new JSONObject()
                .put("allowed", allowed()).put("running", service != null)
                .put("stopped", prefs.getBoolean("stopped", false))
                .put("detail", detail).toString());
        } catch (JSONException impossible) { throw new AssertionError(impossible); }
    }

    boolean register(DeliveryService owner) {
        starting = false;
        if (!requested(app) || !available()) return false;
        service = owner;
        problem = "";
        update(false);
        return service == owner;
    }

    void unregister(DeliveryService owner) {
        if (service != owner) return;
        service = null;
        update(false);
    }

    void serviceDenied() {
        starting = false;
        problem = "Android ограничил запуск службы. Поиск доступен, пока приложение открыто.";
        update(false);
    }

    private void stopService() {
        if (service == null) return;
        DeliveryService old = service;
        service = null;
        old.finish();
    }

    private void failEngine() {
        failed = true;
        problem = "Фоновая очередь недоступна. Откройте «Искру» и проверьте свободное место.";
        stopService();
        if (ui == null) closeRadios();
        report();
    }

    /** The service grants background lifetime; in its absence the visible UI still works. */
    void update(boolean mayStart) {
        boolean desired = requested(app) && available();
        if (!desired) stopService();
        else if (mayStart && service == null && !starting && ui != null) {
            starting = true;
            problem = "";
            try {
                app.startForegroundService(new Intent(app, DeliveryService.class));
            } catch (RuntimeException restricted) {
                serviceDenied();
                return;
            }
        }
        if (enabled() && (ui != null || service != null)) {
            if (ui == null && !headless) {
                try {
                    engine.begin(this::send);
                    headless = true;
                    for (String p : new ArrayList<>(peers)) engine.up(p);
                    main.postDelayed(timer, 5000);
                } catch (RuntimeException error) { failEngine(); return; }
            }
            running = true;
            lan.start();
            boolean eligible = app.getPackageManager().hasSystemFeature(PackageManager.FEATURE_BLUETOOTH_LE);
            for (String permission : BT_PERMISSIONS)
                eligible &= app.checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED;
            if (eligible) ble.start(); else ble.stop();
        } else closeRadios();
        report();
    }

    private void endBackground() {
        main.removeCallbacks(timer);
        if (!headless) return;
        headless = false;
        try { engine.end(); } catch (RuntimeException error) { failEngine(); }
    }

    private void closeRadios() {
        endBackground();
        if (!running) return;
        running = false;
        ble.stop();
        lan.stop();
        peers.clear();
        try { if (transfer != null && transfer.isHeld()) transfer.release(); }
        catch (RuntimeException ignored) {}
    }

    private final Runnable timer = new Runnable() {
        @Override public void run() {
            if (!headless) return;
            try { engine.tick(); } catch (RuntimeException error) { failEngine(); return; }
            if (headless) main.postDelayed(this, 5000);
        }
    };

    // Never hold a permanent CPU lock. Limit even a busy/malicious peer to
    // short bursts. Discovery and normal idle time rely on system callbacks.
    private void wakeForTransfer() {
        if (!headless || SystemClock.elapsedRealtime() < nextWake) return;
        nextWake = SystemClock.elapsedRealtime() + 60000;
        try {
            if (transfer == null) {
                transfer = app.getSystemService(PowerManager.class)
                    .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "iskra:handoff");
                transfer.setReferenceCounted(false);
            }
            transfer.acquire(12000);
        } catch (RuntimeException ignored) {}
    }

    void send(String peer, String data) {
        if (!running || !peers.contains(peer) || data.length() > 4096) return;
        if (peer.startsWith("ble:")) ble.send(peer, data);
        if (peer.startsWith("lan:")) lan.send(peer, data);
    }

    @Override public void up(String peer) {
        if (!running || !peers.add(peer)) return;
        if (ui != null && !awaitingAck) ui.event("up", peer, null);
        if (headless) try { engine.up(peer); } catch (RuntimeException error) { failEngine(); }
    }

    @Override public void down(String peer) {
        if (!peers.remove(peer)) return;
        if (ui != null && !awaitingAck) ui.event("down", peer, null);
        if (headless) try { engine.down(peer); } catch (RuntimeException error) { failEngine(); }
    }

    @Override public void data(String peer, String data) {
        if (!running || !peers.contains(peer)) return;
        if (ui != null && !awaitingAck) ui.event("data", peer, data);
        if (headless) try {
            if (data.startsWith("M[\"list\"") || data.startsWith("M[\"packet\"") ||
                    data.startsWith("M[\"get\"")) wakeForTransfer();
            engine.data(peer, data);
        } catch (RuntimeException error) { failEngine(); }
    }

    @Override public void status(String message) {
        if (ui != null) ui.event("status", null, message);
    }
}
