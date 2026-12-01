package com.hurricanecontrols.dashboard;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** Restarts the alert listener after the phone boots or the app is updated, if it was switched on. */
public class BootReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        String action = intent == null ? null : intent.getAction();
        if (!Intent.ACTION_BOOT_COMPLETED.equals(action) && !Intent.ACTION_MY_PACKAGE_REPLACED.equals(action)) return;
        if (!new NtfyConfig(context).enabled()) return;
        try {
            NtfyService.start(context);
        } catch (RuntimeException e) {
            // Some phone makers refuse a background start here; the app restarts it the next time it is opened.
        }
    }
}
