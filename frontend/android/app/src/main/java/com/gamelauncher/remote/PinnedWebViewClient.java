package com.gamelauncher.remote;

import android.content.Context;
import android.content.SharedPreferences;
import android.net.Uri;
import android.net.http.SslCertificate;
import android.net.http.SslError;
import android.os.Build;
import android.os.Bundle;
import android.util.Log;
import android.webkit.SslErrorHandler;
import android.webkit.WebView;
import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeWebViewClient;
import java.io.ByteArrayInputStream;
import java.security.MessageDigest;
import java.security.cert.CertificateFactory;
import java.security.cert.X509Certificate;

/**
 * O PC usa um certificado autoassinado próprio. A WebView recusaria a conexão; aqui ela é aceita
 * somente se o SHA-256 da chave pública (SPKI) do certificado for igual ao fixado para aquele
 * host:porta durante o pareamento. Qualquer outro certificado (ataque no Wi-Fi) é recusado.
 */
public class PinnedWebViewClient extends BridgeWebViewClient {
    static final String PREFS = "gl_tls_pins";
    private static final String TAG = "GLTlsPin";
    private final Context context;

    public PinnedWebViewClient(Bridge bridge) {
        super(bridge);
        this.context = bridge.getContext();
    }

    static String pinKey(String host, int port) {
        return (host == null ? "" : host.toLowerCase()) + ":" + port;
    }

    @Override
    public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) {
        try {
            Uri uri = Uri.parse(error.getUrl());
            int port = uri.getPort() > 0 ? uri.getPort() : 443;
            SharedPreferences prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
            String expected = prefs.getString(pinKey(uri.getHost(), port), null);
            String actual = spkiSha256(error.getCertificate());
            if (expected != null && actual != null && MessageDigest.isEqual(expected.getBytes(), actual.getBytes())) {
                handler.proceed();
                return;
            }
            Log.w(TAG, "Certificado recusado para " + uri.getHost() + ":" + port + " (fixado=" + (expected != null) + ")");
        } catch (Exception e) {
            Log.w(TAG, "Falha ao validar certificado: " + e.getMessage());
        }
        handler.cancel();
    }

    static String spkiSha256(SslCertificate sslCert) throws Exception {
        if (sslCert == null) return null;
        X509Certificate x509;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            x509 = sslCert.getX509Certificate();
        } else {
            Bundle state = SslCertificate.saveState(sslCert);
            byte[] der = state == null ? null : state.getByteArray("x509-certificate");
            if (der == null) return null;
            x509 = (X509Certificate) CertificateFactory.getInstance("X.509").generateCertificate(new ByteArrayInputStream(der));
        }
        if (x509 == null) return null;
        byte[] digest = MessageDigest.getInstance("SHA-256").digest(x509.getPublicKey().getEncoded());
        StringBuilder sb = new StringBuilder(digest.length * 2);
        for (byte b : digest) sb.append(String.format("%02x", b));
        return sb.toString();
    }
}
