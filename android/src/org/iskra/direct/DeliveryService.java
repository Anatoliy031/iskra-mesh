package org.iskra.direct;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;

/** The notification and Android service outlive the Activity and its WebView. */
public final class DeliveryService extends Service {
    private static final String CHANNEL = "iskra.nearby";
    private static final String STOP = "org.iskra.direct.STOP_DELIVERY";
    private static final int ID = 121;
    private DeliveryHub hub;

    private Notification notification() {
        NotificationManager nm = getSystemService(NotificationManager.class);
        NotificationChannel channel = new NotificationChannel(CHANNEL, "Фоновая доставка",
            NotificationManager.IMPORTANCE_LOW);
        channel.setDescription("Работа «Искры» при выключенном экране");
        channel.setShowBadge(false);
        nm.createNotificationChannel(channel);
        int flags = PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT;
        Intent launch = new Intent(this, MainActivity.class)
            .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent open = PendingIntent.getActivity(this, 0, launch, flags);
        Intent stop = new Intent(this, DeliveryService.class).setAction(STOP);
        PendingIntent pause = PendingIntent.getService(this, 1, stop, flags);
        int icon = getResources().getIdentifier("ic_delivery", "drawable", getPackageName());
        Notification.Builder builder = new Notification.Builder(this, CHANNEL)
            .setContentTitle("ИСКРА · Фоновая доставка")
            .setContentText("Поиск и обмен с устройствами рядом")
            .setSmallIcon(icon != 0 ? icon : android.R.drawable.stat_notify_sync)
            .setColor(0xffff7951).setContentIntent(open)
            .setOngoing(true).setOnlyAlertOnce(true).setShowWhen(false)
            .setCategory(Notification.CATEGORY_SERVICE)
            .addAction(new Notification.Action.Builder(null, "Остановить", pause).build());
        if (Build.VERSION.SDK_INT >= 31)
            builder.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE);
        return builder.build();
    }

    static boolean notificationsVisible(Context context) {
        NotificationManager nm = context.getSystemService(NotificationManager.class);
        NotificationChannel channel = nm.getNotificationChannel(CHANNEL);
        return nm.areNotificationsEnabled() &&
            (channel == null || channel.getImportance() != NotificationManager.IMPORTANCE_NONE);
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && STOP.equals(intent.getAction())) {
            DeliveryHub.get(this).stop();
            stopSelf(startId);
            return START_NOT_STICKY;
        }
        try {
            // Call immediately, before decoding a queue or touching Bluetooth.
            Notification notice = notification();
            if (Build.VERSION.SDK_INT >= 29) {
                startForeground(ID, notice, ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE);
            } else startForeground(ID, notice);
        } catch (RuntimeException denied) {
            DeliveryHub.get(this).serviceDenied();
            stopSelf(startId);
            return START_NOT_STICKY;
        }
        hub = DeliveryHub.get(this);
        if (!hub.register(this)) {
            finish();
            return START_NOT_STICKY;
        }
        return START_STICKY;
    }

    void finish() {
        stopForeground(STOP_FOREGROUND_REMOVE);
        stopSelf();
    }

    @Override public void onDestroy() {
        if (hub != null) hub.unregister(this);
        super.onDestroy();
    }

    @Override public IBinder onBind(Intent intent) { return null; }
}
