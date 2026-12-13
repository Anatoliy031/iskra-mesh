package org.iskra.direct;

import android.Manifest;
import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Insets;
import android.media.AudioManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.PersistableBundle;
import android.util.Base64;
import android.view.WindowInsets;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.view.Gravity;
import android.widget.Toast;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Locale;
import java.util.concurrent.ConcurrentLinkedQueue;

@SuppressWarnings("deprecation")
public final class MainActivity extends Activity implements DeliveryHub.UI {
    private static final String HOST = "appassets.androidplatform.net";
    private static final String HOME = "https://" + HOST + "/index.html";
    private static final int PAPER = 0xff0c121c;
    private static final int MEDIA = 1, IMPORT = 2, EXPORT = 3, BLUETOOTH = 4;
    private DeliveryHub delivery;
    private NfcTags nfc;
    private boolean ready, recoveryScreen;
    private static long lastRendererExit;
    private FrameLayout root;
    // @JavascriptInterface runs on the WebView bridge thread. Keep update order
    // across a rapid send → screen lock without blocking either thread.
    private final ConcurrentLinkedQueue<Runnable> radioCommands = new ConcurrentLinkedQueue<>();
    private WebView web;
    private PermissionRequest pending;
    private boolean asking, visible, resumed;
    private ValueCallback<Uri[]> chooser;
    private byte[] wav;

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        setVolumeControlStream(AudioManager.STREAM_MUSIC);
        root = new FrameLayout(this);
        root.setBackgroundColor(PAPER);
        setContentView(root);
        getWindow().setStatusBarColor(PAPER);
        getWindow().setNavigationBarColor(PAPER);
        if (Build.VERSION.SDK_INT >= 30) {
            getWindow().setDecorFitsSystemWindows(false);
            root.setOnApplyWindowInsetsListener((view, insets) -> {
                Insets safe = insets.getInsets(WindowInsets.Type.systemBars()
                    | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                view.setPadding(safe.left, safe.top, safe.right, safe.bottom);
                return WindowInsets.CONSUMED;
            });
        }
        delivery = DeliveryHub.get(this);
        nfc = new NfcTags(this, (type, data) -> event(type, null, data));
        try { web = new WebView(this); }
        catch (RuntimeException missingWebView) { showRecovery(); return; }
        root.addView(web);
        web.setBackgroundColor(PAPER);
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setBlockNetworkLoads(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setCacheMode(WebSettings.LOAD_NO_CACHE);
        web.setWebViewClient(new LocalOnly());
        web.setWebChromeClient(new Chrome());
        web.addJavascriptInterface(new Bridge(), "Android");
        web.loadUrl(HOME);
    }

    // A renderer can be reclaimed while locked or fail repeatedly on an
    // incompatible system WebView. Never enter a recreate loop, or suspend
    // an already running background worker to show this native screen.
    private void showRecovery() {
        recoveryScreen = true;
        int pad = Math.round(24 * getResources().getDisplayMetrics().density);
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setGravity(Gravity.CENTER_VERTICAL);
        box.setPadding(pad, pad, pad, pad);
        TextView title = new TextView(this);
        title.setText("ИСКРА");
        title.setTextColor(0xffff845b);
        title.setTextSize(25);
        box.addView(title);
        TextView body = new TextView(this);
        body.setPadding(0,pad,0,pad);
        body.setTextColor(0xfff5f7fc);
        body.setTextSize(17);
        body.setText("Не удалось открыть чат. Обновите Android System WebView или Chrome и попробуйте снова. " +
            "Удаление «Искры» приведёт к потере истории и ключа." +
            (DeliveryHub.requested(this) ? "\n\nФоновая доставка включена. Проверьте уведомление службы." : ""));
        box.addView(body);
        Button retry = new Button(this);
        retry.setText("Открыть чат снова");
        retry.setAllCaps(false);
        retry.setOnClickListener(v -> recreate());
        box.addView(retry);
        Button exit = new Button(this);
        exit.setText("Закрыть окно");
        exit.setAllCaps(false);
        exit.setOnClickListener(v -> finish());
        box.addView(exit);
        android.widget.ScrollView scroll = new android.widget.ScrollView(this);
        scroll.setFillViewport(true);
        scroll.addView(box);
        root.addView(scroll);
    }

    private static boolean local(Uri uri) {
        return "https".equals(uri.getScheme()) && HOST.equals(uri.getHost())
            && (uri.getPort() == -1 || uri.getPort() == 443) && uri.getUserInfo() == null;
    }

    // Serve a single self-contained document. Never let a request fall through to the network.
    private final class LocalOnly extends WebViewClient {
        private boolean retried;

        @Override public boolean onRenderProcessGone(WebView w, RenderProcessGoneDetail detail) {
            if (web != w) return true;
            drainRadioCommands();
            web = null;
            ready = false;
            delivery.detach(MainActivity.this);
            ((FrameLayout) w.getParent()).removeView(w);
            w.destroy();
            long time = android.os.SystemClock.elapsedRealtime();
            boolean repeated = lastRendererExit != 0 && time - lastRendererExit < 120_000;
            lastRendererExit = time;
            if (detail.didCrash() || repeated) showRecovery();
            else if (visible && !isFinishing()) recreate();
            return true;
        }

        @Override public boolean shouldOverrideUrlLoading(WebView w, WebResourceRequest r) {
            return true;
        }

        @Override public WebResourceResponse shouldInterceptRequest(WebView w, WebResourceRequest r) {
            if (HOME.equals(r.getUrl().toString()) && "GET".equals(r.getMethod())) {
                try {
                    return new WebResourceResponse("text/html", "UTF-8", getAssets().open("index.html"));
                } catch (IOException ignored) { }
            }
            return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found",
                Collections.emptyMap(), new ByteArrayInputStream(new byte[0]));
        }

        @Override public void onReceivedError(WebView w, WebResourceRequest r, WebResourceError error) {
            // Some WebView releases enforce the network block before shouldInterceptRequest.
            if (!r.isForMainFrame() || retried || !HOME.equals(r.getUrl().toString())) return;
            retried = true;
            try (InputStream input = getAssets().open("index.html")) {
                ByteArrayOutputStream bytes = new ByteArrayOutputStream();
                byte[] chunk = new byte[16384];
                int n;
                while ((n = input.read(chunk)) != -1) bytes.write(chunk, 0, n);
                String html = new String(bytes.toByteArray(), StandardCharsets.UTF_8);
                w.post(() -> {
                    if (web == w) w.loadDataWithBaseURL(HOME, html, "text/html", null, HOME);
                });
            } catch (IOException e) {
                toast("Не удалось открыть приложение");
            }
        }
    }

    private final class Chrome extends WebChromeClient {
        @Override public void onPermissionRequest(PermissionRequest request) {
            if (!visible || asking || !local(request.getOrigin())) {
                request.deny();
                return;
            }
            ArrayList<String> missing = new ArrayList<>();
            for (String resource : request.getResources()) {
                String permission;
                if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(resource))
                    permission = Manifest.permission.RECORD_AUDIO;
                else if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(resource))
                    permission = Manifest.permission.CAMERA;
                else {
                    request.deny();
                    return;
                }
                if (checkSelfPermission(permission) != PackageManager.PERMISSION_GRANTED)
                    missing.add(permission);
            }
            if (missing.isEmpty()) {
                request.grant(request.getResources());
            } else {
                asking = true;
                pending = request;
                requestPermissions(missing.toArray(new String[0]), MEDIA);
            }
        }

        @Override public void onPermissionRequestCanceled(PermissionRequest request) {
            if (request == pending) pending = null;
        }

        @Override public boolean onShowFileChooser(WebView w, ValueCallback<Uri[]> result,
                                                    FileChooserParams params) {
            if (!visible || chooser != null || params.getMode() != FileChooserParams.MODE_OPEN) {
                result.onReceiveValue(null);
                return true;
            }
            boolean image = false;
            for (String type : params.getAcceptTypes())
                if (type.startsWith("image/")) image = true;
            // WAV files are sometimes reported as application/octet-stream by document providers.
            Intent picker = new Intent(Intent.ACTION_OPEN_DOCUMENT)
                .addCategory(Intent.CATEGORY_OPENABLE).setType(image ? "image/*" : "*/*")
                .putExtra(Intent.EXTRA_LOCAL_ONLY, true);
            chooser = result;
            try {
                startActivityForResult(picker, IMPORT);
            } catch (RuntimeException e) {
                chooser = null;
                result.onReceiveValue(null);
                toast("Не удалось открыть список файлов");
            }
            return true;
        }
    }

    @Override public void onRequestPermissionsResult(int code, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(code, permissions, results);
        if (code == BLUETOOTH) {
            asking = false;
            delivery.update(visible);
            for (int i = 0; i < results.length; ++i) {
                if (results[i] != PackageManager.PERMISSION_GRANTED &&
                        !Manifest.permission.POST_NOTIFICATIONS.equals(permissions[i])) {
                    event("status", null, Build.VERSION.SDK_INT >= 31 ?
                        "Для Bluetooth разрешите поиск устройств поблизости" :
                        "Для поиска по Bluetooth Android требует доступ к местоположению");
                    break;
                }
            }
            return;
        }
        if (code != MEDIA) return;
        PermissionRequest request = pending;
        asking = false;
        pending = null;
        if (request == null) return;
        boolean granted = visible && results.length > 0;
        for (int result : results) granted &= result == PackageManager.PERMISSION_GRANTED;
        if (granted) request.grant(request.getResources());
        else request.deny();
    }

    // POST_NOTIFICATIONS is optional for connectedDevice foreground services.
    // Denying it must not prevent exchange or disable the in-app stop control.
    private void requestNearbyPermissions() {
        if (!visible || asking || !delivery.enabled()) return;
        ArrayList<String> missing = new ArrayList<>();
        if (getPackageManager().hasSystemFeature(PackageManager.FEATURE_BLUETOOTH_LE)) {
            for (String p : DeliveryHub.BT_PERMISSIONS)
                if (checkSelfPermission(p) != PackageManager.PERMISSION_GRANTED) missing.add(p);
        } else event("status", null, "Bluetooth LE недоступен. Используется локальная сеть.");
        if (Build.VERSION.SDK_INT >= 33 && delivery.allowed() &&
                checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED)
            missing.add(Manifest.permission.POST_NOTIFICATIONS);
        if (!missing.isEmpty()) {
            asking = true;
            requestPermissions(missing.toArray(new String[0]), BLUETOOTH);
        }
    }

    @Override public void event(String type, String peer, String data) {
        if (web == null) return;
        try {
            JSONObject message = new JSONObject().put("type", type).put("peer", peer).put("data", data);
            String json = message.toString().replace("\u2028", "\\u2028").replace("\u2029", "\\u2029");
            web.evaluateJavascript("window.iskraEvent && window.iskraEvent(" + json + ")", null);
        } catch (JSONException ignored) { }
    }

    public final class Bridge {
        @JavascriptInterface public boolean supportsBackground() { return true; }
        @JavascriptInterface public boolean hasNfc() { return nfc.available(); }

        @JavascriptInterface public void postMessage(String raw) {
            if (raw == null || raw.length() > 32 * 1024 * 1024) return;
            try {
                JSONObject obj = new JSONObject(raw);
                String op = obj.getString("op");
                String data = obj.optString("data");
                if ("save".equals(op)) {
                    // Decode off the UI thread, before asking where to write.
                    byte[] audio = Base64.decode(data, Base64.DEFAULT);
                    String name = obj.optString("name");
                    runOnUiThread(() -> save(audio, name));
                } else if ("bgSync".equals(op) || data.length() <= 65536) {
                    String peer = obj.optString("peer");
                    if (op.startsWith("bg") || "background".equals(op) ||
                            "start".equals(op) || "stopBLE".equals(op) || "send".equals(op)) {
                        radioCommands.add(() -> command(op, peer, data));
                        runOnUiThread(MainActivity.this::drainRadioCommands);
                    } else runOnUiThread(() -> command(op, peer, data));
                }
            } catch (JSONException | IllegalArgumentException e) {
                runOnUiThread(() -> toast("Не удалось прочитать данные"));
            }
        }
    }

    private void drainRadioCommands() {
        Runnable task;
        while ((task = radioCommands.poll()) != null) task.run();
    }

    private void save(byte[] audio, String name) {
        if (!visible || wav != null) return;
        if (audio.length < 44 || audio[0] != 'R' || audio[1] != 'I' || audio[2] != 'F' || audio[3] != 'F'
                || audio[8] != 'W' || audio[9] != 'A' || audio[10] != 'V' || audio[11] != 'E') {
            toast("Файл WAV повреждён");
            return;
        }
        if (!name.toLowerCase(Locale.ROOT).endsWith(".wav") || name.length() > 100
                || name.contains("/") || name.contains("\\")) name = "Iskra.wav";
        Intent picker = new Intent(Intent.ACTION_CREATE_DOCUMENT)
            .addCategory(Intent.CATEGORY_OPENABLE).setType("audio/wav")
            .putExtra(Intent.EXTRA_TITLE, name).putExtra(Intent.EXTRA_LOCAL_ONLY, true);
        wav = audio;
        try {
            startActivityForResult(picker, EXPORT);
        } catch (RuntimeException e) {
            wav = null;
            toast("Не удалось выбрать место для файла");
        }
    }

    private void command(String op, String peer, String data) {
        if ("bgHello".equals(op)) {
            ready = true;
            if (visible) delivery.attach(this);
            return;
        }
        if (!visible || web == null || !delivery.owns(this)) return;
        try {
            switch (op) {
                case "wake":
                    web.setKeepScreenOn("on".equals(data));
                    break;
                case "nfcRead":
                    if (resumed) nfc.start(null);
                    break;
                case "nfcWrite":
                    if (resumed) nfc.start(data);
                    break;
                case "nfcStop":
                    nfc.stop();
                    break;
                case "bgSync":
                    delivery.replace(data);
                    break;
                case "bgAck":
                    delivery.acknowledge();
                    break;
                case "bgClear":
                    delivery.clear();
                    break;
                case "background":
                    delivery.background("on".equals(data));
                    if (delivery.allowed()) requestNearbyPermissions();
                    break;
                case "start":
                    delivery.start();
                    requestNearbyPermissions();
                    break;
                case "stopBLE":
                    delivery.stop();
                    break;
                case "send":
                    delivery.send(peer, data);
                    break;
                case "share":
                    Intent share = new Intent(Intent.ACTION_SEND).setType("text/plain")
                        .putExtra(Intent.EXTRA_TEXT, data);
                    startActivity(Intent.createChooser(share, "Поделиться"));
                    break;
                case "copy":
                    ClipData clip = ClipData.newPlainText("ИСКРА", data);
                    PersistableBundle extras = new PersistableBundle();
                    extras.putBoolean("android.content.extra.IS_SENSITIVE", true);
                    clip.getDescription().setExtras(extras);
                    getSystemService(ClipboardManager.class).setPrimaryClip(clip);
                    if (Build.VERSION.SDK_INT < 33) toast("Скопировано");
                    break;
                case "paste":
                    ClipData from = getSystemService(ClipboardManager.class).getPrimaryClip();
                    CharSequence text = from != null && from.getItemCount() > 0
                        ? from.getItemAt(0).getText() : null;
                    if (text == null || text.length() == 0) toast("В буфере обмена нет текста");
                    else if (text.length() > 65536) toast("Слишком длинный текст");
                    else event("paste", null, text.toString());
                    break;
            }
        } catch (RuntimeException e) {
            toast("Не удалось выполнить действие");
        }
    }

    @Override protected void onActivityResult(int code, int result, Intent data) {
        super.onActivityResult(code, result, data);
        Uri uri = result == RESULT_OK && data != null ? data.getData() : null;
        boolean selected = uri != null && "content".equals(uri.getScheme());
        if (code == IMPORT && chooser != null) {
            ValueCallback<Uri[]> callback = chooser;
            chooser = null;
            callback.onReceiveValue(selected ? new Uri[] { uri } : null);
        } else if (code == EXPORT && wav != null) {
            byte[] audio = wav;
            wav = null;
            if (selected) new Thread(() -> write(uri, audio), "iskra-wav").start();
        }
    }

    private void write(Uri uri, byte[] audio) {
        try (OutputStream out = getContentResolver().openOutputStream(uri, "wt")) {
            if (out == null) throw new IOException();
            out.write(audio);
        } catch (RuntimeException | IOException e) {
            runOnUiThread(() -> toast("Не удалось записать файл WAV"));
            return;
        }
        runOnUiThread(() -> toast("Файл WAV сохранён"));
    }

    private void toast(String message) {
        Toast.makeText(getApplicationContext(), message, Toast.LENGTH_SHORT).show();
    }

    @Override protected void onStart() {
        super.onStart();
        visible = true;
        if (web == null) { if (!recoveryScreen) recreate(); return; }
        web.onResume();
        if (ready) delivery.attach(this);
    }

    @Override protected void onResume() {
        super.onResume();
        resumed = true;
    }

    @Override protected void onPause() {
        resumed = false;
        nfc.stop();
        if (web != null && ready) web.evaluateJavascript(
            "window.iskraCheckpoint && window.iskraCheckpoint()", null);
        super.onPause();
    }

    @Override protected void onStop() {
        drainRadioCommands();
        visible = false;
        delivery.detach(this);
        if (web != null) {
            web.evaluateJavascript("window.iskraPause && window.iskraPause()", null);
            web.onPause();
        }
        super.onStop();
    }

    @Override protected void onDestroy() {
        if (pending != null) pending.deny();
        if (chooser != null) chooser.onReceiveValue(null);
        delivery.detach(this);
        if (web != null) {
            web.removeJavascriptInterface("Android");
            ((FrameLayout) web.getParent()).removeView(web);
            web.destroy();
            web = null;
        }
        super.onDestroy();
    }

    @Override public void onBackPressed() {
        if (web == null) { super.onBackPressed(); return; }
        web.evaluateJavascript("!!(window.iskraBack && window.iskraBack())", result -> {
            if (!"true".equals(result) && visible) super.onBackPressed();
        });
    }
}
