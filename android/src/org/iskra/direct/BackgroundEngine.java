package org.iskra.direct;

import android.content.Context;
import android.content.res.AssetManager;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.AtomicFile;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.security.SecureRandom;
import java.util.Arrays;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * One native radio owner at a time. DeliveryHub serializes Activity, Service and
 * Bluetooth events on the main looper. No references to a view or Activity.
 * The encrypted checkpoint and its handoff flag are a single atomic record.
 */
final class BackgroundEngine {
    interface Sender { void send(String peer, String data); }
    private static final String ALIAS = "iskra.radio.v2";
    private static final int MAX_BYTES = 32 * 1024 * 1024;
    private static final String[] SOURCES = {
        "runtime.js", "vendor/nacl.js", "protocol.js", "mesh.js", "worker.js"
    };
    private static BackgroundEngine instance;
    static BackgroundEngine get(Context context) {
        if (instance == null) instance = new BackgroundEngine(context.getApplicationContext());
        return instance;
    }

    private final AssetManager assets;
    private final AtomicFile file;
    private final SecureRandom rng = new SecureRandom();
    private SecretKey key;
    private String snapshot;
    private boolean dirty, loaded;
    private IskraJs js;
    private Sender sender;

    private BackgroundEngine(Context context) {
        assets = context.getAssets();
        file = new AtomicFile(new File(context.getNoBackupFilesDir(), "iskra-radio-2.bin"));
    }

    // Credential-encrypted private storage. Access after the first unlock of
    // this boot, including later screen locks; never open a pre-unlock copy.
    private SecretKey key(boolean create) throws Exception {
        if (key != null) return key;
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        SecretKey existing = (SecretKey) store.getKey(ALIAS, null);
        if (existing != null) return key = existing;
        if (!create) throw new IOException("Missing key");
        KeyGenerator kg = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        kg.init(new KeyGenParameterSpec.Builder(ALIAS,
                KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256).build());
        return key = kg.generateKey();
    }
    private void load() {
        if (loaded) return;
        try {
            byte[] data;
            try { data = file.readFully(); }
            catch (java.io.FileNotFoundException missing) {
                if (file.getBaseFile().exists()) throw missing;
                loaded = true;
                return;
            }
            if (data.length < 29 || data.length > MAX_BYTES+29) throw new IOException("Size");
            Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
            c.init(Cipher.DECRYPT_MODE, key(false), new GCMParameterSpec(128,data,0,12));
            byte[] plain = c.doFinal(data,12,data.length-12);
            dirty = plain[0] == 1;
            snapshot = new String(plain,1,plain.length-1,StandardCharsets.UTF_8);
            loaded = true;
        } catch (Exception e) {
            throw new IllegalStateException("Не удалось открыть сохранённую очередь",e);
        }
    }

    private void store(String state, boolean changed) {
        if (loaded && state.equals(snapshot) && changed == dirty) return;
        FileOutputStream out = null;
        try {
            byte[] bytes = state.getBytes(StandardCharsets.UTF_8);
            if (bytes.length > MAX_BYTES) throw new IOException("Size");
            Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
            c.init(Cipher.ENCRYPT_MODE,key(true));
            byte[] iv = c.getIV();
            if (iv.length != 12) throw new IOException("IV");
            byte[] plain = new byte[bytes.length+1];
            plain[0] = (byte)(changed ? 1 : 0);
            System.arraycopy(bytes,0,plain,1,bytes.length);
            byte[] encrypted = c.doFinal(plain);
            Arrays.fill(plain,(byte)0);
            out = file.startWrite();
            out.write(iv);
            out.write(encrypted);
            file.finishWrite(out);
            snapshot = state;
            dirty = changed;
            loaded = true;
        } catch (Exception e) {
            if (out != null) file.failWrite(out);
            throw new IllegalStateException("Не удалось сохранить фоновую очередь",e);
        }
    }

    boolean available() { load(); return snapshot != null; }
    boolean dirty() { load(); return dirty; }
    String snapshot() { load(); return snapshot; }
    void replace(String data) {
        load();
        if (dirty || js != null) return; // worker changes must reach localStorage first
        if (data==null||data.length()<20||data.length()>MAX_BYTES)
            throw new IllegalArgumentException("Invalid checkpoint size");
        store(data,false);
    }
    void ack() { if (dirty()) store(snapshot,false); }
    void clear() {
        end();
        file.delete();
        loaded = true; snapshot = null; dirty = false; key = null;
        try {
            KeyStore store = KeyStore.getInstance("AndroidKeyStore");
            store.load(null);
            store.deleteEntry(ALIAS);
        } catch (Exception e) {
            if (file.getBaseFile().exists()) throw new IllegalStateException("Ошибка удаления",e);
        }
    }

    String asset(String name) throws IOException {
        try (InputStream in = assets.open("engine/"+name);
             ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] block = new byte[8192];
            int n;
            while ((n = in.read(block)) > 0) out.write(block,0,n);
            return out.toString("UTF-8");
        }
    }
    void begin(Sender target) {
        if (js != null) { sender = target; return; }
        if (!available()) throw new IllegalStateException("Нет данных для фонового обмена");
        try {
            js = new IskraJs();
            for(String name : SOURCES) js.eval(asset(name));
            if (!"ready".equals(js.call("iskraBoot",snapshot)))
                throw new IllegalStateException("Ошибка запуска");
            sender = target;
        } catch (IOException | RuntimeException | LinkageError failure) {
            end();
            throw new IllegalStateException("Не удалось запустить фоновый обмен",failure);
        }
    }
    void end() {
        if (js != null) js.close();
        js = null;
        sender = null;
    }
    private void input(String type, String peer, String payload) {
        if (js == null) return;
        byte[] entropy = new byte[32];rng.nextBytes(entropy);
        String digits = "0123456789abcdef";
        StringBuilder seed=new StringBuilder(64);
        for(byte b:entropy)seed.append(digits.charAt((b&255)>>>4)).append(digits.charAt(b&15));
        try {
            JSONObject result = new JSONObject(js.call("iskraStep",type,peer,payload,seed.toString()));
            // Persist incoming mail before advertising a receipt, including on relay phones.
            if (result.has("snapshot")) store(result.getString("snapshot"),true);
            JSONArray frames = result.getJSONArray("frames");
            for (int i=0;i<frames.length() && sender!=null;i++) {
                JSONArray packet = frames.getJSONArray(i);
                sender.send(packet.getString(0),packet.getString(1));
            }
        } catch (JSONException | RuntimeException failed) {
            end(); // discard any uncommitted JS state
            throw new IllegalStateException("Ошибка фоновой передачи",failed);
        }
    }
    void up(String peer) { input("up",peer,""); }
    void down(String peer) { input("down",peer,""); }
    void tick() { input("tick","",""); }
    void data(String peer,String data) {
        if (data!=null && data.length()<=4096) input("data",peer,data);
    }
}
