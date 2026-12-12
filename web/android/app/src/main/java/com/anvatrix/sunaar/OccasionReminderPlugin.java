package com.anvatrix.sunaar;

import android.Manifest;
import android.content.pm.ApplicationInfo;
import android.os.Build;
import android.content.Intent;
import android.provider.Settings;

import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.net.URI;

@CapacitorPlugin(name = "OccasionReminders", permissions = {
    @Permission(alias = "notifications", strings = { Manifest.permission.POST_NOTIFICATIONS })
})
public class OccasionReminderPlugin extends Plugin {
    @PluginMethod public void selectAccount(PluginCall call) {
        String owner = call.getString("owner", "");
        synchronized (OccasionReminderJob.class) {
            if (!owner.equals(OccasionReminderJob.prefs(getContext()).getString("owner", ""))) {
                OccasionReminderJob.clear(getContext(), owner);
            }
        }
        status(call);
    }

    @PluginMethod public void takeOpen(PluginCall call) {
        String owner = call.getString("owner", "");
        getActivity().runOnUiThread(() -> {
            Intent intent = getActivity().getIntent();
            boolean open = intent != null && !owner.isEmpty() && owner.equals(intent.getStringExtra(OccasionReminderJob.OPEN_OWNER))
                    && owner.equals(OccasionReminderJob.prefs(getContext()).getString("owner", ""));
            if (intent != null) intent.removeExtra(OccasionReminderJob.OPEN_OWNER);
            JSObject result = new JSObject();
            result.put("open", open);
            call.resolve(result);
        });
    }

    @PluginMethod public void status(PluginCall call) {
        JSObject result = new JSObject();
        result.put("enabled", OccasionReminderJob.prefs(getContext()).contains("grant"));
        result.put("allowed", OccasionReminderJob.allowed(getContext()));
        call.resolve(result);
    }

    @PluginMethod public void ask(PluginCall call) {
        OccasionReminderJob.channel(getContext());
        if (Build.VERSION.SDK_INT >= 33 && getPermissionState("notifications") != PermissionState.GRANTED) {
            requestPermissionForAlias("notifications", call, "permissionResult");
        } else status(call);
    }

    @PermissionCallback private void permissionResult(PluginCall call) { status(call); }

    @PluginMethod public void settings(PluginCall call) {
        Intent intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                android.net.Uri.parse("package:" + getContext().getPackageName()));
        getActivity().startActivity(intent);
        call.resolve();
    }

    @PluginMethod public void configure(PluginCall call) {
        String grant = call.getString("grant", "");
        String endpoint = call.getString("endpoint", "");
        try {
            URI uri = new URI(endpoint);
            String host = uri.getHost();
            boolean local = "127.0.0.1".equals(host) && "http".equals(uri.getScheme())
                    && (getContext().getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0;
            boolean production = ("erpmobile.anvatrix.cloud".equals(host) || "erp.anvatrix.cloud".equals(host))
                    && "https".equals(uri.getScheme()) && (uri.getPort() < 0 || uri.getPort() == 443);
            if ((!local && !production) || !"/api/mobile/reminder-count".equals(uri.getPath())
                    || uri.getUserInfo()!=null || uri.getQuery()!=null || uri.getFragment()!=null
                    || grant.isEmpty() || grant.length()>8192) {
                call.reject("Invalid ERP notification configuration."); return;
            }
        } catch (Exception invalid) { call.reject("Invalid ERP notification endpoint."); return; }
        OccasionReminderJob.channel(getContext());
        if (!OccasionReminderJob.schedule(getContext(), call.getString("owner", ""), grant, endpoint)) {
            call.reject("Android reminders could not be enabled."); return;
        }
        status(call);
    }

    @PluginMethod public void present(PluginCall call) {
        OccasionReminderJob.present(getContext(), call.getString("owner", ""), call.getString("day", ""),
                call.getString("occasion", ""), call.getInt("count", 0), false);
        call.resolve();
    }

    @PluginMethod public void testConnectedReminder(PluginCall call) {
        String owner = call.getString("owner", "");
        new Thread(() -> {
            String result = OccasionReminderJob.refresh(getContext(), owner, true);
            JSObject response = new JSObject();
            response.put("state", result);
            call.resolve(response);
        }, "pilot-connected-reminder").start();
    }

    @PluginMethod public void disable(PluginCall call) {
        String owner = call.getString("owner", "");
        synchronized (OccasionReminderJob.class) {
            if (owner.equals(OccasionReminderJob.prefs(getContext()).getString("owner", ""))) {
                OccasionReminderJob.clear(getContext(), owner);
            }
        }
        status(call);
    }
}
