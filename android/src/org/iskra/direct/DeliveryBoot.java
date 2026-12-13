package org.iskra.direct;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** Only honours a previously enabled search. No direct boot or forced-stop bypass. */
public final class DeliveryBoot extends BroadcastReceiver {
    @Override public void onReceive(Context context, Intent intent) {
        String action = intent.getAction();
        if (!Intent.ACTION_BOOT_COMPLETED.equals(action) && !Intent.ACTION_MY_PACKAGE_REPLACED.equals(action))
            return;
        if (!DeliveryHub.requested(context)) return;
        try {
            context.startForegroundService(new Intent(context, DeliveryService.class));
        } catch (RuntimeException restricted) {
            // The OS or an OEM can restrict auto-start. Retry from the next foreground UI.
        }
    }
}
