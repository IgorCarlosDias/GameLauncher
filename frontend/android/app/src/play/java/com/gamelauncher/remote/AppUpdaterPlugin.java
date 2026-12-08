package com.gamelauncher.remote;

import android.content.Context;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.os.Build;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Implementação Play Store (read-only): sem download de APK, sem FileProvider install intent
 * e sem uso de REQUEST_INSTALL_PACKAGES. As atualizações são gerenciadas pela Google Play Store.
 */
@CapacitorPlugin(name = "AppUpdater")
public class AppUpdaterPlugin extends Plugin {

    @PluginMethod
    public void getAppInfo(final PluginCall call) {
        Context context = getContext();
        if (context == null) {
            call.reject("Contexto Android indisponível.");
            return;
        }
        try {
            PackageInfo info = getPackageInfoCompat(context);
            long versionCode = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P
                ? info.getLongVersionCode()
                : getLegacyVersionCode(info);

            JSObject res = new JSObject();
            res.put("versionName", info.versionName != null ? info.versionName : "0.0.0");
            res.put("versionCode", versionCode);
            res.put("packageName", context.getPackageName());
            res.put("canInstallPackages", false);
            res.put("distributionChannel", "play");
            res.put("selfUpdateSupported", false);
            res.put("sdkInt", Build.VERSION.SDK_INT);
            call.resolve(res);
        } catch (Exception ex) {
            call.reject("Não foi possível ler a versão instalada do aplicativo: " + ex.getMessage(), ex);
        }
    }

    @PluginMethod
    public void canInstallPackages(final PluginCall call) {
        JSObject res = new JSObject();
        res.put("granted", false);
        res.put("sdkInt", Build.VERSION.SDK_INT);
        call.resolve(res);
    }

    @PluginMethod
    public void openInstallPermissionSettings(final PluginCall call) {
        call.reject("Atualização externa desabilitada na versão Google Play.", "PLAY_CHANNEL_DISABLED");
    }

    @PluginMethod
    public void downloadAndInstall(final PluginCall call) {
        call.reject("Atualização externa desabilitada na versão Google Play.", "PLAY_CHANNEL_DISABLED");
    }

    @PluginMethod
    public void installPendingApk(final PluginCall call) {
        call.reject("Atualização externa desabilitada na versão Google Play.", "PLAY_CHANNEL_DISABLED");
    }

    @PluginMethod
    public void cancelDownload(final PluginCall call) {
        JSObject res = new JSObject();
        res.put("cancelled", false);
        call.resolve(res);
    }

    @PluginMethod
    public void cleanupCache(final PluginCall call) {
        JSObject res = new JSObject();
        res.put("cleaned", 0);
        call.resolve(res);
    }

    @SuppressWarnings("deprecation")
    private static PackageInfo getPackageInfoCompat(Context context) throws PackageManager.NameNotFoundException {
        PackageManager pm = context.getPackageManager();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            return pm.getPackageInfo(context.getPackageName(), PackageManager.PackageInfoFlags.of(0));
        }
        return pm.getPackageInfo(context.getPackageName(), 0);
    }

    @SuppressWarnings("deprecation")
    private static long getLegacyVersionCode(PackageInfo info) {
        return info.versionCode;
    }
}
