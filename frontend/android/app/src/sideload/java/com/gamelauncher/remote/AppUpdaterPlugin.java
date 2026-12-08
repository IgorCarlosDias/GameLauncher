package com.gamelauncher.remote;

import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.BufferedInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.regex.Pattern;

/**
 * Flavor sideload: Plugin nativo Capacitor para download via HTTPS oficial do GitHub Releases,
 * verificação obrigatória de checksum SHA-256 e instalação nativa do APK via FileProvider.
 */
@CapacitorPlugin(name = "AppUpdater")
public class AppUpdaterPlugin extends Plugin {

    private static final String UPDATES_SUBDIR = "updates";
    private static final int CONNECT_TIMEOUT_MS = 15000;
    private static final int READ_TIMEOUT_MS = 60000;
    private static final int MAX_REDIRECTS = 5;
    private static final int BUFFER_SIZE = 16384;
    private static final long PROGRESS_THROTTLE_MS = 110L;
    private static final Pattern SHA256_HEX_PATTERN = Pattern.compile("^[0-9a-f]{64}$");

    private static final Set<String> ALLOWED_GITHUB_HOSTS = new HashSet<>(
        Arrays.asList(
            "github.com",
            "api.github.com",
            "objects.githubusercontent.com",
            "release-assets.githubusercontent.com"
        )
    );

    private final AtomicBoolean isDownloading = new AtomicBoolean(false);
    private final AtomicBoolean cancelRequested = new AtomicBoolean(false);
    private volatile File pendingApkFile = null;

    private static boolean isAllowedOfficialGithubHttpsUrl(String rawUrl) {
        if (rawUrl == null || rawUrl.trim().isEmpty()) return false;
        try {
            URL url = new URL(rawUrl.trim());
            if (!"https".equalsIgnoreCase(url.getProtocol())) return false;
            String host = url.getHost() != null ? url.getHost().toLowerCase(Locale.ROOT) : "";
            return ALLOWED_GITHUB_HOSTS.contains(host);
        } catch (Exception ex) {
            return false;
        }
    }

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
            res.put("canInstallPackages", canRequestInstall(context));
            res.put("distributionChannel", "sideload");
            res.put("selfUpdateSupported", true);
            res.put("sdkInt", Build.VERSION.SDK_INT);
            call.resolve(res);
        } catch (Exception ex) {
            call.reject("Não foi possível ler a versão instalada do aplicativo: " + ex.getMessage(), ex);
        }
    }

    @PluginMethod
    public void canInstallPackages(final PluginCall call) {
        Context context = getContext();
        if (context == null) {
            call.reject("Contexto Android indisponível.");
            return;
        }
        JSObject res = new JSObject();
        res.put("granted", canRequestInstall(context));
        res.put("sdkInt", Build.VERSION.SDK_INT);
        call.resolve(res);
    }

    @PluginMethod
    public void openInstallPermissionSettings(final PluginCall call) {
        Context context = getContext();
        if (context == null) {
            call.reject("Contexto Android indisponível.");
            return;
        }
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                Intent intent = new Intent(
                    Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:" + context.getPackageName())
                );
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                context.startActivity(intent);
            }
            JSObject res = new JSObject();
            res.put("opened", true);
            call.resolve(res);
        } catch (Exception ex) {
            call.reject("Não foi possível abrir as configurações de instalação do Android: " + ex.getMessage(), ex);
        }
    }

    @PluginMethod
    public void downloadAndInstall(final PluginCall call) {
        final String rawUrl = call.getString("url", "");
        final String rawFileName = call.getString("fileName", "GameLauncher-update.apk");
        final String expectedSha256 = call.getString("expectedSha256", "");
        final String normalizedExpectedSha = expectedSha256 != null
            ? expectedSha256.trim().toLowerCase(Locale.ROOT)
            : "";

        // Hardening (A5): exige download exclusivamente via HTTPS oficial do GitHub
        if (!isAllowedOfficialGithubHttpsUrl(rawUrl)) {
            call.reject(
                "URL bloqueada por segurança: o download de atualização deve usar exclusivamente HTTPS oficial do GitHub (github.com / objects.githubusercontent.com).",
                "UNTRUSTED_UPDATE_URL"
            );
            return;
        }

        // Hardening (A5): exige checksum SHA-256 válido obrigatório antes de instalar
        if (!SHA256_HEX_PATTERN.matcher(normalizedExpectedSha).matches()) {
            call.reject(
                "Checksum SHA-256 obrigatório ausente ou inválido. Instalação bloqueada por segurança.",
                "MISSING_SHA256"
            );
            return;
        }

        final Context appContext = getContext() != null ? getContext().getApplicationContext() : null;
        if (appContext == null) {
            call.reject("Contexto Android indisponível.");
            return;
        }

        if (!isDownloading.compareAndSet(false, true)) {
            call.reject("Já existe um download de atualização em andamento.");
            return;
        }

        cancelRequested.set(false);
        final String safeFileName = sanitizeApkFileName(rawFileName);

        Thread worker = new Thread(
            () -> {
                File partFile = null;
                try {
                    File updatesDir = new File(appContext.getCacheDir(), UPDATES_SUBDIR);
                    if (!updatesDir.exists() && !updatesDir.mkdirs()) {
                        throw new IOException("Não foi possível criar diretório temporário de atualização.");
                    }

                    clearDirectory(updatesDir);
                    pendingApkFile = null;

                    partFile = new File(updatesDir, safeFileName + ".part");
                    File finalApkFile = new File(updatesDir, safeFileName);

                    emitProgress("downloading", 0, 0L, -1L);

                    HttpURLConnection conn = openGithubHttpsFollowingRedirects(rawUrl);
                    long totalBytes = -1L;
                    long downloadedBytes = 0L;
                    MessageDigest sha256Digest = MessageDigest.getInstance("SHA-256");

                    try {
                        int status = conn.getResponseCode();
                        if (status != HttpURLConnection.HTTP_OK) {
                            throw new IOException("GitHub respondeu HTTP " + status + " ao baixar o APK.");
                        }

                        totalBytes = conn.getContentLengthLong();
                        byte[] buffer = new byte[BUFFER_SIZE];
                        long lastNotifyAt = 0L;
                        int lastPercent = -1;

                        try (
                            InputStream in = new BufferedInputStream(conn.getInputStream(), BUFFER_SIZE);
                            FileOutputStream out = new FileOutputStream(partFile)
                        ) {
                            int read;
                            while ((read = in.read(buffer)) != -1) {
                                if (cancelRequested.get()) {
                                    throw new CancelledException();
                                }
                                out.write(buffer, 0, read);
                                sha256Digest.update(buffer, 0, read);
                                downloadedBytes += read;

                                long now = System.currentTimeMillis();
                                int pct = totalBytes > 0
                                    ? (int) Math.min(100L, (downloadedBytes * 100L) / totalBytes)
                                    : -1;
                                if (now - lastNotifyAt >= PROGRESS_THROTTLE_MS || (pct >= 0 && pct != lastPercent && pct == 100)) {
                                    emitProgress("downloading", pct, downloadedBytes, totalBytes);
                                    lastNotifyAt = now;
                                    lastPercent = pct;
                                }
                            }
                            out.flush();
                        }
                    } finally {
                        conn.disconnect();
                    }

                    if (downloadedBytes < 1024L || !isZipMagicHeader(partFile)) {
                        throw new IOException("O arquivo baixado não é um pacote APK válido.");
                    }

                    emitProgress("verifying", 100, downloadedBytes, totalBytes > 0 ? totalBytes : downloadedBytes);

                    String actualSha = bytesToHex(sha256Digest.digest());
                    if (!actualSha.equalsIgnoreCase(normalizedExpectedSha)) {
                        throw new IOException(
                            "Falha na verificação obrigatória SHA-256 do APK baixado (integridade comprometida)."
                        );
                    }

                    if (finalApkFile.exists()) {
                        //noinspection ResultOfMethodCallIgnored
                        finalApkFile.delete();
                    }
                    if (!partFile.renameTo(finalApkFile)) {
                        throw new IOException("Falha ao finalizar o arquivo APK no cache local.");
                    }
                    partFile = null;
                    pendingApkFile = finalApkFile;

                    JSObject res = new JSObject();
                    res.put("fileName", safeFileName);
                    res.put("sizeBytes", downloadedBytes);
                    res.put("sha256", actualSha);

                    if (!canRequestInstall(appContext)) {
                        res.put("status", "permission_required");
                        emitProgress("permission_required", 100, downloadedBytes, downloadedBytes);
                        call.resolve(res);
                        return;
                    }

                    emitProgress("installing", 100, downloadedBytes, downloadedBytes);
                    launchInstallerIntent(appContext, finalApkFile);
                    res.put("status", "installer_launched");
                    call.resolve(res);
                } catch (CancelledException ce) {
                    if (partFile != null && partFile.exists()) {
                        //noinspection ResultOfMethodCallIgnored
                        partFile.delete();
                    }
                    emitProgress("cancelled", 0, 0L, -1L);
                    call.reject("Download cancelado pelo usuário.", "CANCELLED");
                } catch (Exception ex) {
                    if (partFile != null && partFile.exists()) {
                        //noinspection ResultOfMethodCallIgnored
                        partFile.delete();
                    }
                    emitProgress("error", 0, 0L, -1L);
                    call.reject(ex.getMessage() != null ? ex.getMessage() : "Falha ao baixar atualização.", ex);
                } finally {
                    isDownloading.set(false);
                }
            },
            "GameLauncher-AppUpdater"
        );
        worker.start();
    }

    @PluginMethod
    public void installPendingApk(final PluginCall call) {
        Context appContext = getContext() != null ? getContext().getApplicationContext() : null;
        if (appContext == null) {
            call.reject("Contexto Android indisponível.");
            return;
        }

        File target = resolvePendingApkFile(appContext);
        if (target == null || !target.exists() || target.length() < 1024L) {
            call.reject("Nenhum pacote APK baixado encontrado para instalar.");
            return;
        }

        if (!canRequestInstall(appContext)) {
            JSObject res = new JSObject();
            res.put("status", "permission_required");
            res.put("fileName", target.getName());
            call.resolve(res);
            return;
        }

        try {
            launchInstallerIntent(appContext, target);
            JSObject res = new JSObject();
            res.put("status", "installer_launched");
            res.put("fileName", target.getName());
            call.resolve(res);
        } catch (Exception ex) {
            call.reject("Não foi possível abrir o instalador do Android: " + ex.getMessage(), ex);
        }
    }

    @PluginMethod
    public void cancelDownload(final PluginCall call) {
        cancelRequested.set(true);
        JSObject res = new JSObject();
        res.put("cancelled", true);
        call.resolve(res);
    }

    @PluginMethod
    public void cleanupCache(final PluginCall call) {
        Context appContext = getContext() != null ? getContext().getApplicationContext() : null;
        if (appContext == null) {
            call.reject("Contexto Android indisponível.");
            return;
        }
        if (isDownloading.get()) {
            JSObject res = new JSObject();
            res.put("cleaned", 0);
            res.put("skipped", true);
            call.resolve(res);
            return;
        }
        File updatesDir = new File(appContext.getCacheDir(), UPDATES_SUBDIR);
        int cleaned = clearDirectory(updatesDir);
        pendingApkFile = null;
        JSObject res = new JSObject();
        res.put("cleaned", cleaned);
        call.resolve(res);
    }

    private File resolvePendingApkFile(Context context) {
        if (pendingApkFile != null && pendingApkFile.exists()) {
            return pendingApkFile;
        }
        File updatesDir = new File(context.getCacheDir(), UPDATES_SUBDIR);
        File[] files = updatesDir.listFiles();
        if (files == null) return null;
        File newest = null;
        for (File f : files) {
            if (f != null && f.isFile() && f.getName().endsWith(".apk")) {
                if (newest == null || f.lastModified() > newest.lastModified()) {
                    newest = f;
                }
            }
        }
        pendingApkFile = newest;
        return newest;
    }

    private void emitProgress(String phase, int progress, long downloadedBytes, long totalBytes) {
        JSObject payload = new JSObject();
        payload.put("phase", phase);
        payload.put("progress", progress);
        payload.put("downloadedBytes", downloadedBytes);
        payload.put("totalBytes", totalBytes);
        notifyListeners("downloadProgress", payload);
    }

    private static HttpURLConnection openGithubHttpsFollowingRedirects(String initialUrl) throws IOException {
        URL currentUrl = new URL(initialUrl);

        for (int redirectCount = 0; redirectCount <= MAX_REDIRECTS; redirectCount++) {
            if (!isAllowedOfficialGithubHttpsUrl(currentUrl.toString())) {
                throw new IOException("Redirecionamento bloqueado: domínio fora do GitHub HTTPS oficial.");
            }

            HttpURLConnection conn = (HttpURLConnection) currentUrl.openConnection();
            conn.setInstanceFollowRedirects(false);
            conn.setConnectTimeout(CONNECT_TIMEOUT_MS);
            conn.setReadTimeout(READ_TIMEOUT_MS);
            conn.setRequestMethod("GET");
            conn.setRequestProperty("Accept", "application/vnd.android.package-archive, application/octet-stream, */*");

            int status = conn.getResponseCode();
            if (
                status == HttpURLConnection.HTTP_MOVED_PERM ||
                status == HttpURLConnection.HTTP_MOVED_TEMP ||
                status == HttpURLConnection.HTTP_SEE_OTHER ||
                status == 307 ||
                status == 308
            ) {
                String location = conn.getHeaderField("Location");
                conn.disconnect();
                if (location == null || location.trim().isEmpty()) {
                    throw new IOException("Redirecionamento HTTP sem cabeçalho Location.");
                }
                currentUrl = new URL(currentUrl, location);
                continue;
            }
            return conn;
        }
        throw new IOException("Excesso de redirecionamentos ao baixar o APK.");
    }

    private static void launchInstallerIntent(Context context, File apkFile) {
        Uri contentUri = FileProvider.getUriForFile(
            context,
            context.getPackageName() + ".fileprovider",
            apkFile
        );
        Intent intent = new Intent(Intent.ACTION_VIEW);
        intent.setDataAndType(contentUri, "application/vnd.android.package-archive");
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        intent.putExtra(Intent.EXTRA_NOT_UNKNOWN_SOURCE, true);
        context.startActivity(intent);
    }

    private static boolean canRequestInstall(Context context) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            PackageManager pm = context.getPackageManager();
            return pm != null && pm.canRequestPackageInstalls();
        }
        return true;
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

    private static String sanitizeApkFileName(String raw) {
        String base = raw == null ? "" : raw.trim();
        int slash = Math.max(base.lastIndexOf('/'), base.lastIndexOf('\\'));
        if (slash >= 0) {
            base = base.substring(slash + 1);
        }
        base = base.replaceAll("[^A-Za-z0-9._-]", "");
        if (base.isEmpty() || base.startsWith(".")) {
            base = "GameLauncher-update.apk";
        }
        if (!base.toLowerCase(Locale.ROOT).endsWith(".apk")) {
            base = base + ".apk";
        }
        return base;
    }

    private static boolean isZipMagicHeader(File file) {
        byte[] magic = new byte[4];
        try (FileInputStream fis = new FileInputStream(file)) {
            int read = fis.read(magic);
            return read == 4 && magic[0] == 0x50 && magic[1] == 0x4B && magic[2] == 0x03 && magic[3] == 0x04;
        } catch (IOException ex) {
            return false;
        }
    }

    private static int clearDirectory(File dir) {
        if (dir == null || !dir.exists() || !dir.isDirectory()) return 0;
        File[] children = dir.listFiles();
        if (children == null) return 0;
        int deleted = 0;
        for (File child : children) {
            if (child != null && child.isFile() && child.delete()) {
                deleted++;
            }
        }
        return deleted;
    }

    private static String bytesToHex(byte[] digest) {
        StringBuilder sb = new StringBuilder(digest.length * 2);
        for (byte b : digest) {
            sb.append(String.format(Locale.ROOT, "%02x", b & 0xFF));
        }
        return sb.toString();
    }

    private static final class CancelledException extends Exception {}
}
