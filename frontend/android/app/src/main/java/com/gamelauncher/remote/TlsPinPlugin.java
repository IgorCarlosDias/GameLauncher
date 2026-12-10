package com.gamelauncher.remote;

import android.content.Context;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/** Guarda o SHA-256 (SPKI) do certificado de cada PC pareado, por host:porta. */
@CapacitorPlugin(name = "TlsPin")
public class TlsPinPlugin extends Plugin {

    @PluginMethod
    public void setPin(PluginCall call) {
        String host = call.getString("host");
        Integer port = call.getInt("port");
        String sha256 = call.getString("sha256", "").toLowerCase();
        if (host == null || host.isEmpty() || port == null || !sha256.matches("^[0-9a-f]{64}$")) {
            call.reject("Pin inválido");
            return;
        }
        getContext().getSharedPreferences(PinnedWebViewClient.PREFS, Context.MODE_PRIVATE)
            .edit().putString(PinnedWebViewClient.pinKey(host, port), sha256).commit();
        forgetAcceptedCertificates(call);
    }

    @PluginMethod
    public void removePin(PluginCall call) {
        String host = call.getString("host");
        Integer port = call.getInt("port");
        if (host == null || port == null) { call.reject("host/port obrigatórios"); return; }
        getContext().getSharedPreferences(PinnedWebViewClient.PREFS, Context.MODE_PRIVATE)
            .edit().remove(PinnedWebViewClient.pinKey(host, port)).commit();
        forgetAcceptedCertificates(call);
    }

    /**
     * A WebView lembra os certificados aceitos até o app fechar. Ao trocar ou remover um pin,
     * esquece essas decisões para que o próximo acesso passe de novo pela validação.
     */
    private void forgetAcceptedCertificates(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            if (getBridge() != null && getBridge().getWebView() != null) {
                getBridge().getWebView().clearSslPreferences();
            }
            call.resolve();
        });
    }

    @PluginMethod
    public void getPin(PluginCall call) {
        String host = call.getString("host");
        Integer port = call.getInt("port");
        JSObject ret = new JSObject();
        ret.put("sha256", host == null || port == null ? null
            : getContext().getSharedPreferences(PinnedWebViewClient.PREFS, Context.MODE_PRIVATE)
                .getString(PinnedWebViewClient.pinKey(host, port), null));
        call.resolve(ret);
    }
}
