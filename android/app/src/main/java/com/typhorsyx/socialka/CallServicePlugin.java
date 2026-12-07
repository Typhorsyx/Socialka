package com.typhorsyx.socialka;

import android.Manifest;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.PowerManager;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.util.ArrayList;
import java.util.List;

@CapacitorPlugin(
    name = "CallService",
    permissions = {
        @Permission(alias = "microphone", strings = { Manifest.permission.RECORD_AUDIO }),
        @Permission(alias = "notifications", strings = { Manifest.permission.POST_NOTIFICATIONS })
    }
)
public class CallServicePlugin extends Plugin {
    private BroadcastReceiver leaveReceiver;
    private boolean startRequested;

    @Override
    public void load() {
        IntentFilter filter = new IntentFilter(CallService.ACTION_LEAVE);
        leaveReceiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context context, Intent intent) {
                if (intent == null || !CallService.ACTION_LEAVE.equals(intent.getAction())) return;
                JSObject payload = new JSObject();
                startRequested = false;
                notifyListeners("leaveRequested", payload, true);
                context.stopService(new Intent(context, CallService.class));
            }
        };
        ContextCompat.registerReceiver(getContext(), leaveReceiver, filter, ContextCompat.RECEIVER_NOT_EXPORTED);
    }

    @PluginMethod
    public void start(PluginCall call) {
        startRequested = true;
        List<String> missingAliases = new ArrayList<>();
        if (!isGranted(Manifest.permission.RECORD_AUDIO)) missingAliases.add("microphone");
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            !isGranted(Manifest.permission.POST_NOTIFICATIONS)) {
            missingAliases.add("notifications");
        }
        if (!missingAliases.isEmpty()) {
            requestPermissionForAliases(missingAliases.toArray(new String[0]), call, "startAfterPermissions");
            return;
        }
        startService(call);
    }

    @PermissionCallback
    private void startAfterPermissions(PluginCall call) {
        if (!isGranted(Manifest.permission.RECORD_AUDIO)) {
            call.reject("Microphone permission is required for a call.");
            return;
        }
        // Notifications are requested on Android 13+, but a denial does not block the foreground call service.
        startService(call);
    }

    private boolean isGranted(String permission) {
        return ContextCompat.checkSelfPermission(getContext(), permission) == PackageManager.PERMISSION_GRANTED;
    }

    private void startService(PluginCall call) {
        if (!startRequested) {
            call.reject("The call was stopped before the foreground service could start.");
            return;
        }
        String title = call.getString("title", "");
        Intent serviceIntent = new Intent(getContext(), CallService.class)
            .putExtra(CallService.EXTRA_TITLE, title == null ? "" : title);
        try {
            ContextCompat.startForegroundService(getContext(), serviceIntent);
            JSObject result = new JSObject();
            result.put("started", true);
            call.resolve(result);
        } catch (Exception error) {
            call.reject("Could not start the call foreground service.", error);
        }
    }

    // The web client calls this once it is ready, which removes the native wake-up screen.
    @PluginMethod
    public void hideSplash(PluginCall call) {
        android.app.Activity activity = getActivity();
        if (activity instanceof MainActivity) ((MainActivity) activity).hideWakeSplash();
        call.resolve();
    }

    @PluginMethod
    public void stop(PluginCall call) {
        startRequested = false;
        boolean stopped = getContext().stopService(new Intent(getContext(), CallService.class));
        JSObject result = new JSObject();
        result.put("stopped", stopped);
        call.resolve(result);
    }

    @PluginMethod
    public void openBatterySettings(PluginCall call) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) {
            JSObject result = new JSObject();
            result.put("opened", false);
            call.resolve(result);
            return;
        }
        try {
            Intent intent = new Intent(
                android.provider.Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
                Uri.parse("package:" + getContext().getPackageName())
            );
            getActivity().startActivity(intent);
            JSObject result = new JSObject();
            result.put("opened", true);
            call.resolve(result);
        } catch (Exception requestError) {
            try {
                Intent fallback = new Intent(android.provider.Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS);
                getActivity().startActivity(fallback);
                JSObject result = new JSObject();
                result.put("opened", true);
                call.resolve(result);
            } catch (Exception fallbackError) {
                call.reject("Could not open battery optimization settings.", fallbackError);
            }
        }
    }

    @PluginMethod
    public void isIgnoringBatteryOptimizations(PluginCall call) {
        boolean value = Build.VERSION.SDK_INT < Build.VERSION_CODES.M;
        if (!value) {
            PowerManager manager = getContext().getSystemService(PowerManager.class);
            value = manager != null && manager.isIgnoringBatteryOptimizations(getContext().getPackageName());
        }
        JSObject result = new JSObject();
        result.put("value", value);
        call.resolve(result);
    }

    @Override
    protected void handleOnDestroy() {
        if (leaveReceiver != null) {
            try { getContext().unregisterReceiver(leaveReceiver); }
            catch (IllegalArgumentException ignored) { }
            leaveReceiver = null;
        }
    }
}
