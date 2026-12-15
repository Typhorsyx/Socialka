package com.typhorsyx.socialka;

import android.content.ComponentName;
import android.content.Context;
import android.content.pm.PackageManager;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

// Switches the home screen icon to match the style chosen in the app (classic, sunset, mint).
// Each style is an activity-alias in AndroidManifest.xml; exactly one of them is enabled at a time.
@CapacitorPlugin(name = "AppIcon")
public class AppIconPlugin extends Plugin {
    private static final String[] THEMES = { "classic", "sunset", "mint" };
    private static final String DEFAULT_THEME = "classic";

    private static String aliasName(String theme) {
        return "com.typhorsyx.socialka.Icon" + Character.toUpperCase(theme.charAt(0)) + theme.substring(1);
    }

    private static boolean isKnown(String theme) {
        if (theme == null) return false;
        for (String known : THEMES) if (known.equals(theme)) return true;
        return false;
    }

    private static boolean isActive(Context context, String theme) {
        int state = context.getPackageManager().getComponentEnabledSetting(new ComponentName(context.getPackageName(), aliasName(theme)));
        if (state == PackageManager.COMPONENT_ENABLED_STATE_ENABLED) return true;
        // Not touched yet: the manifest decides, and only the classic alias is enabled there.
        return state == PackageManager.COMPONENT_ENABLED_STATE_DEFAULT && DEFAULT_THEME.equals(theme);
    }

    private static String activeTheme(Context context) {
        for (String theme : THEMES) if (isActive(context, theme)) return theme;
        return DEFAULT_THEME;
    }

    @PluginMethod
    public void getIcon(PluginCall call) {
        JSObject result = new JSObject();
        result.put("theme", activeTheme(getContext()));
        call.resolve(result);
    }

    @PluginMethod
    public void setIcon(PluginCall call) {
        String theme = call.getString("theme", DEFAULT_THEME);
        if (!isKnown(theme)) {
            call.reject("Unknown theme");
            return;
        }
        Context context = getContext();
        JSObject result = new JSObject();
        result.put("theme", theme);
        if (activeTheme(context).equals(theme)) {
            result.put("changed", false);
            call.resolve(result);
            return;
        }
        PackageManager pm = context.getPackageManager();
        try {
            // Turn the new alias on first, then the others off, so the app is never left without a launcher icon.
            pm.setComponentEnabledSetting(new ComponentName(context.getPackageName(), aliasName(theme)),
                PackageManager.COMPONENT_ENABLED_STATE_ENABLED, PackageManager.DONT_KILL_APP);
            for (String other : THEMES) {
                if (other.equals(theme)) continue;
                pm.setComponentEnabledSetting(new ComponentName(context.getPackageName(), aliasName(other)),
                    PackageManager.COMPONENT_ENABLED_STATE_DISABLED, PackageManager.DONT_KILL_APP);
            }
            result.put("changed", true);
            call.resolve(result);
        } catch (RuntimeException error) {
            call.reject("Icon was not changed: " + error.getMessage());
        }
    }
}
