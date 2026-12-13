package org.iskra.direct;

import android.content.Context;
import android.net.nsd.NsdManager;
import android.net.nsd.NsdServiceInfo;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;

import java.io.BufferedInputStream;
import java.io.Closeable;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.InterfaceAddress;
import java.net.NetworkInterface;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.ByteBuffer;
import java.nio.charset.CharsetDecoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.Semaphore;

/** Local Bonjour discovery and UTF-8 lines over TCP. State and listener calls belong
 * to the UI thread. A stopped session cannot attach sockets to a later session. */
@SuppressWarnings("deprecation") // Serialized resolveService is available back to API 26.
public final class LanLink {
    public interface Listener {
        void up(String peer);
        void down(String peer);
        void data(String peer, String data);
        void status(String message);
    }

    private static final String TYPE = "_iskra._tcp.";
    private static final int MAX_LINE = 4096;
    private static final int MAX_OUT = 4;
    private final Handler ui = new Handler(Looper.getMainLooper());
    private final Listener listener;
    private final NsdManager nsd;
    private final WifiManager wifi;
    private Session session;

    public LanLink(Context context, Listener listener) {
        this.listener = listener;
        Context app = context.getApplicationContext();
        nsd = app.getSystemService(NsdManager.class);
        wifi = app.getSystemService(WifiManager.class);
    }

    public void start() {
        if (session != null) return;
        if (nsd == null) {
            listener.status("Поиск по локальной сети недоступен");
            return;
        }
        session = new Session();
        new Thread(session::listen, "iskra-listen").start();
    }

    public void stop() {
        Session previous = session;
        session = null;
        if (previous != null) previous.shutdown();
    }

    public void send(String peer, String data) {
        if (session == null) return;
        Session.Link link = session.links.get(peer);
        if (link == null) return;
        byte[] line = Frames.encode(data);
        if (line != null && !link.out.offer(line)) link.end();
    }

    static final class Frames {
        private final byte[] line = new byte[MAX_LINE];
        private final CharsetDecoder decoder = StandardCharsets.UTF_8.newDecoder();

        static byte[] encode(String data) {
            if (data == null || data.isEmpty() || data.length() > MAX_LINE ||
                    data.indexOf('\n') >= 0 || data.indexOf('\r') >= 0) return null;
            byte[] line = (data + "\n").getBytes(StandardCharsets.UTF_8);
            return line.length <= MAX_LINE + 1 ? line : null;
        }

        // A partial final frame must never be delivered if a peer disappears.
        String next(InputStream stream) throws IOException {
            int used = 0, c;
            while ((c = stream.read()) != -1) {
                if (c == '\n' && used > 0) return decoder.decode(ByteBuffer.wrap(line, 0, used)).toString();
                if (c == '\n' || c == '\r' || used == line.length) throw new IOException("Invalid LAN frame");
                line[used++] = (byte)c;
            }
            return null;
        }
    }

    private static void close(Closeable socket) {
        if (socket != null) try { socket.close(); } catch (IOException ignored) {}
    }

    // Only accept directly connected neighbours. A Bonjour record isn't authority
    // to dial arbitrary Internet hosts, even if an Internet connection exists.
    private static boolean neighbour(InetAddress remote) throws IOException {
        if (remote == null || remote.isMulticastAddress() || remote.isAnyLocalAddress() ||
                remote.isLoopbackAddress()) return false;
        byte[] address = remote.getAddress();
        for (NetworkInterface nic : Collections.list(NetworkInterface.getNetworkInterfaces())) {
            for (InterfaceAddress local : nic.getInterfaceAddresses()) {
                int bits = local.getNetworkPrefixLength();
                byte[] base = local.getAddress().getAddress();
                if (bits <= 0 || base.length != address.length || bits > base.length * 8) continue;
                int i = 0;
                while (bits > 0) {
                    int mask = 0xff00 >> Math.min(8, bits);
                    if (((base[i] ^ address[i]) & mask & 0xff) != 0) break;
                    i++;
                    bits -= 8;
                }
                if (bits <= 0) return true;
            }
        }
        return false;
    }

    private final class Session implements NsdManager.DiscoveryListener {
        final String name = UUID.randomUUID().toString().replace("-", "");
        final Map<String, Link> links = new HashMap<>();
        final Map<String, NsdServiceInfo> found = new LinkedHashMap<>();
        final Set<String> outbound = new HashSet<>();
        final Semaphore incoming = new Semaphore(8);
        volatile boolean closed;
        ServerSocket server;
        WifiManager.MulticastLock lock;
        boolean registering, discovering, resolving, restarting;
        // NsdManager indexes pending operations by listener identity.
        final NsdManager.RegistrationListener registration = new NsdManager.RegistrationListener() {
            public void onServiceRegistered(NsdServiceInfo info) {}
            public void onServiceUnregistered(NsdServiceInfo info) {}
            public void onUnregistrationFailed(NsdServiceInfo info, int code) {}
            public void onRegistrationFailed(NsdServiceInfo info, int code) {
                ui.post(Session.this::retry);
            }
        };

        void listen() {
            try (ServerSocket socket = new ServerSocket(0)) {
                ui.post(() -> advertise(socket));
                while (!closed) {
                    Socket accepted = socket.accept();
                    try {
                        if (neighbour(accepted.getInetAddress()) && incoming.tryAcquire()) {
                            ui.post(() -> attach(accepted, null));
                        } else close(accepted);
                    } catch (IOException | RuntimeException e) {
                        close(accepted);
                    }
                }
            } catch (IOException | RuntimeException e) {
                ui.post(this::retry);
            }
        }

        void advertise(ServerSocket socket) {
            if (closed) { close(socket); return; }
            server = socket;
            if (wifi != null) try {
                lock = wifi.createMulticastLock("iskra:nsd");
                lock.acquire();
            } catch (RuntimeException ignored) {} // NSD can also receive via the OS daemon.
            try {
                NsdServiceInfo service = new NsdServiceInfo();
                service.setServiceType(TYPE);
                service.setServiceName(name);
                service.setPort(server.getLocalPort());
                nsd.registerService(service, NsdManager.PROTOCOL_DNS_SD, registration);
                registering = true;
                nsd.discoverServices(TYPE, NsdManager.PROTOCOL_DNS_SD, this);
                discovering = true;
            } catch (RuntimeException e) { retry(); }
        }

        void retry() {
            if (closed || restarting) return;
            restarting = true;
            listener.status("Поиск по Wi-Fi прерван. Повтор через 15 секунд");
            ui.postDelayed(() -> { if (!closed) { stop(); start(); } }, 15_000);
        }

        void shutdown() {
            closed = true;
            close(server);
            if (discovering) try { nsd.stopServiceDiscovery(this); } catch (RuntimeException ignored) {}
            if (registering) try { nsd.unregisterService(registration); } catch (RuntimeException ignored) {}
            if (lock != null && lock.isHeld()) try { lock.release(); } catch (RuntimeException ignored) {}
            for (Link link : new ArrayList<>(links.values())) link.end();
        }

        public void onDiscoveryStarted(String type) {}
        public void onDiscoveryStopped(String type) { ui.post(this::retry); }
        public void onStartDiscoveryFailed(String type, int code) { ui.post(this::retry); }
        public void onStopDiscoveryFailed(String type, int code) {}

        public void onServiceFound(NsdServiceInfo info) {
            ui.post(() -> {
                String other = info.getServiceName();
                // Only the smaller name initiates. Both OSes use the same ordering.
                if (closed || other == null || other.compareTo(name) <= 0 ||
                        !other.matches("[0-9a-f]{32}") || found.size() >= 64) return;
                found.put(other, info);
                resolveNext();
            });
        }

        public void onServiceLost(NsdServiceInfo info) {
            ui.post(() -> found.remove(info.getServiceName()));
        }

        String waiting() {
            for (String id : found.keySet()) if (!outbound.contains(id)) return id;
            return null;
        }

        // Older versions of Android allow only one outstanding resolution per app.
        void resolveNext() {
            if (closed || resolving || outbound.size() >= MAX_OUT) return;
            String id = waiting();
            if (id == null) return;
            outbound.add(id);
            resolving = true;
            NsdManager.ResolveListener callback = new NsdManager.ResolveListener() {
                public void onResolveFailed(NsdServiceInfo info, int code) {
                    ui.post(() -> { resolving = false; release(id); resolveNext(); });
                }
                public void onServiceResolved(NsdServiceInfo info) {
                    ui.post(() -> {
                        resolving = false;
                        if (closed) return;
                        new Thread(() -> connect(id, info), "iskra-connect").start();
                        resolveNext();
                    });
                }
            };
            try { nsd.resolveService(found.get(id), callback); }
            catch (RuntimeException e) { callback.onResolveFailed(null, -1); }
        }

        void connect(String id, NsdServiceInfo info) {
            // A dual-stack phone may advertise several addresses, some unreachable.
            List<InetAddress> hosts = Build.VERSION.SDK_INT >= 34
                    ? info.getHostAddresses() : Collections.singletonList(info.getHost());
            int tried = 0;
            for (InetAddress host : hosts) {
                if (closed || tried >= 3) break;
                Socket s = new Socket();
                try {
                    if (!neighbour(host)) throw new IOException();
                    tried++;
                    if (Build.VERSION.SDK_INT >= 33 && info.getNetwork() != null)
                        info.getNetwork().bindSocket(s); // Wi-Fi without Internet alongside cellular.
                    s.connect(new InetSocketAddress(host, info.getPort()), 3500);
                    ui.post(() -> attach(s, id));
                    return;
                } catch (IOException | RuntimeException e) {
                    close(s);
                }
            }
            ui.post(() -> release(id));
        }

        void release(String target) {
            if (target == null) { incoming.release(); return; }
            if (closed) return;
            // Put a failed/disconnected candidate at the back of the rotation.
            ui.postDelayed(() -> {
                if (closed) return;
                outbound.remove(target);
                NsdServiceInfo info = found.remove(target);
                if (info != null) found.put(target, info);
                resolveNext();
            }, 3000);
        }

        void attach(Socket socket, String target) {
            if (closed) { close(socket); return; }
            Link link = new Link(socket, target);
            links.put(link.id, link);
            link.writer.start();
            new Thread(link::read, "iskra-read").start();
            if (target != null) ui.postDelayed(link::rotate, 60_000);
            listener.up(link.id);
        }

        final class Link {
            final String id = "lan:" + UUID.randomUUID();
            final Socket socket;
            final String target;
            final ArrayBlockingQueue<byte[]> out = new ArrayBlockingQueue<>(128);
            final Semaphore pending = new Semaphore(32);
            final Thread writer = new Thread(this::write, "iskra-write");

            Link(Socket socket, String target) {
                this.socket = socket;
                this.target = target;
            }

            void rotate() {
                if (!links.containsKey(id)) return;
                if (waiting() != null) end();
                else ui.postDelayed(this::rotate, 60_000);
            }

            void end() {
                if (links.remove(id) == null) return;
                close(socket);
                writer.interrupt();
                release(target);
                listener.down(id);
            }

            void write() {
                try {
                    OutputStream stream = socket.getOutputStream();
                    while (!socket.isClosed()) stream.write(out.take());
                } catch (IOException | InterruptedException ignored) {}
                finally { ui.post(this::end); }
            }

            void read() {
                try {
                    socket.setSoTimeout(90_000);
                    InputStream stream = new BufferedInputStream(socket.getInputStream());
                    Frames frames = new Frames();
                    while (!socket.isClosed()) {
                        String value = frames.next(stream);
                        if (value == null) break;
                        pending.acquire();
                        ui.post(() -> {
                            pending.release();
                            if (links.containsKey(id)) listener.data(id, value);
                        });
                    }
                } catch (IOException | InterruptedException ignored) {}
                finally { ui.post(this::end); }
            }
        }
    }
}
