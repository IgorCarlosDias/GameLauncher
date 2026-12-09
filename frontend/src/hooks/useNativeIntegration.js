import { useEffect, useRef } from "react";
import { App as CapApp } from "@capacitor/app";
import { StatusBar, Style as StatusBarStyle } from "@capacitor/status-bar";
import { consumeTopEscapeHandler } from "./useEscapeKey";
import { isNativeApp } from "../api";

/**
 * Integração nativa Android (Capacitor): barra de status escura e botão físico Voltar.
 * Voltar fecha o modal do topo; fora da biblioteca volta para ela; na biblioteca minimiza o app.
 */
export function useNativeIntegration({ page, navigate }) {
  const pageRef = useRef(page);

  useEffect(() => {
    pageRef.current = page;
  }, [page]);

  useEffect(() => {
    if (!isNativeApp()) return undefined;

    StatusBar.setOverlaysWebView({ overlay: false }).catch(() => {});
    StatusBar.setBackgroundColor({ color: "#23272D" }).catch(() => {});
    StatusBar.setStyle({ style: StatusBarStyle.Dark }).catch(() => {});

    let listenerHandle = null;
    let cancelled = false;

    CapApp.addListener("backButton", () => {
      if (consumeTopEscapeHandler()) return;
      if (pageRef.current !== "library") {
        navigate("library");
        return;
      }
      CapApp.minimizeApp().catch(() => {
        CapApp.exitApp();
      });
    })
      .then((handle) => {
        if (cancelled) handle.remove();
        else listenerHandle = handle;
      })
      .catch(() => {});

    return () => {
      cancelled = true;
      listenerHandle?.remove();
    };
  }, [navigate]);
}
