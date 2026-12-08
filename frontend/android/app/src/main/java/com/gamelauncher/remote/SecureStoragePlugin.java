package com.gamelauncher.remote;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * Armazenamento seguro de tokens respaldado pelo Android Keystore (AES-256-GCM).
 * Substitui qualquer ofuscação XOR em localStorage no aplicativo Android nativo.
 */
@CapacitorPlugin(name = "SecureStorage")
public class SecureStoragePlugin extends Plugin {

    private static final String KEYSTORE_PROVIDER = "AndroidKeyStore";
    private static final String KEY_ALIAS = "GameLauncherSecureTokenKey_v1";
    private static final String PREFS_NAME = "gamelauncher_secure_store";
    private static final String TRANSFORMATION = "AES/GCM/NoPadding";
    private static final int GCM_TAG_BITS = 128;

    private SecretKey getOrCreateKey() throws Exception {
        KeyStore keyStore = KeyStore.getInstance(KEYSTORE_PROVIDER);
        keyStore.load(null);
        if (keyStore.containsAlias(KEY_ALIAS)) {
            KeyStore.Entry entry = keyStore.getEntry(KEY_ALIAS, null);
            if (entry instanceof KeyStore.SecretKeyEntry) {
                return ((KeyStore.SecretKeyEntry) entry).getSecretKey();
            }
        }

        KeyGenerator keyGenerator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE_PROVIDER);
        KeyGenParameterSpec spec = new KeyGenParameterSpec.Builder(
            KEY_ALIAS,
            KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .build();
        keyGenerator.init(spec);
        return keyGenerator.generateKey();
    }

    private String encrypt(String plain) throws Exception {
        Cipher cipher = Cipher.getInstance(TRANSFORMATION);
        cipher.init(Cipher.ENCRYPT_MODE, getOrCreateKey());
        byte[] iv = cipher.getIV();
        byte[] encrypted = cipher.doFinal(plain.getBytes(StandardCharsets.UTF_8));
        byte[] combined = new byte[1 + iv.length + encrypted.length];
        combined[0] = (byte) iv.length;
        System.arraycopy(iv, 0, combined, 1, iv.length);
        System.arraycopy(encrypted, 0, combined, 1 + iv.length, encrypted.length);
        return Base64.encodeToString(combined, Base64.NO_WRAP);
    }

    private String decrypt(String encoded) throws Exception {
        byte[] combined = Base64.decode(encoded, Base64.NO_WRAP);
        if (combined.length < 14) return "";
        int ivLen = combined[0] & 0xFF;
        if (combined.length <= 1 + ivLen) return "";
        byte[] iv = new byte[ivLen];
        byte[] cipherBytes = new byte[combined.length - 1 - ivLen];
        System.arraycopy(combined, 1, iv, 0, ivLen);
        System.arraycopy(combined, 1 + ivLen, cipherBytes, 0, cipherBytes.length);

        Cipher cipher = Cipher.getInstance(TRANSFORMATION);
        cipher.init(Cipher.DECRYPT_MODE, getOrCreateKey(), new GCMParameterSpec(GCM_TAG_BITS, iv));
        byte[] plainBytes = cipher.doFinal(cipherBytes);
        return new String(plainBytes, StandardCharsets.UTF_8);
    }

    @PluginMethod
    public void set(final PluginCall call) {
        String key = call.getString("key", "");
        String value = call.getString("value", "");
        if (key == null || key.trim().isEmpty()) {
            call.reject("Chave inválida.");
            return;
        }
        Context ctx = getContext();
        if (ctx == null) {
            call.reject("Contexto Android indisponível.");
            return;
        }
        try {
            SharedPreferences prefs = ctx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
            if (value == null || value.isEmpty()) {
                prefs.edit().remove(key).apply();
            } else {
                prefs.edit().putString(key, encrypt(value)).apply();
            }
            JSObject res = new JSObject();
            res.put("saved", true);
            call.resolve(res);
        } catch (Exception ex) {
            call.reject("Falha ao gravar segredo no Android Keystore: " + ex.getMessage(), ex);
        }
    }

    @PluginMethod
    public void get(final PluginCall call) {
        String key = call.getString("key", "");
        if (key == null || key.trim().isEmpty()) {
            call.reject("Chave inválida.");
            return;
        }
        Context ctx = getContext();
        if (ctx == null) {
            call.reject("Contexto Android indisponível.");
            return;
        }
        try {
            SharedPreferences prefs = ctx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
            String encoded = prefs.getString(key, null);
            String value = encoded != null ? decrypt(encoded) : "";
            JSObject res = new JSObject();
            res.put("value", value);
            call.resolve(res);
        } catch (Exception ex) {
            JSObject res = new JSObject();
            res.put("value", "");
            call.resolve(res);
        }
    }

    @PluginMethod
    public void remove(final PluginCall call) {
        String key = call.getString("key", "");
        Context ctx = getContext();
        if (ctx != null && key != null && !key.trim().isEmpty()) {
            ctx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE).edit().remove(key).apply();
        }
        JSObject res = new JSObject();
        res.put("removed", true);
        call.resolve(res);
    }
}
