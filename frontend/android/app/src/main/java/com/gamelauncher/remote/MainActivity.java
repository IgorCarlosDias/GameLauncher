package com.gamelauncher.remote;

import android.os.Bundle;
import android.webkit.WebSettings;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(WolPlugin.class);
        registerPlugin(SecureStoragePlugin.class);
        registerPlugin(AppUpdaterPlugin.class);
        registerPlugin(TlsPinPlugin.class);
        super.onCreate(savedInstanceState);

        // HTTPS com o PC: certificado autoassinado aceito só se bater com o fixado no pareamento
        if (getBridge() != null) {
            getBridge().setWebViewClient(new PinnedWebViewClient(getBridge()));
        }

        // No flavor sideload, o app roda em https://localhost (Secure Context) mas se conecta
        // ao host local em LAN/Tailscale via http:// e ws:// (IPs privados). O WebView bloqueia
        // isso por padrão como Mixed Content; liberamos aqui apenas no sideload (o network_security_config.xml
        // mantém HTTPS obrigatório no nível do SO para todos os domínios externos).
        if ("sideload".equals(BuildConfig.DISTRIBUTION_CHANNEL)
                && getBridge() != null
                && getBridge().getWebView() != null) {
            getBridge().getWebView().getSettings().setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        }
    }
}
