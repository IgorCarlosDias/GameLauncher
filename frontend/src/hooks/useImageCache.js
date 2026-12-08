import { useCallback, useEffect, useState } from "react";
import {
  getCachedCoverSync,
  getOrFetchCover,
  invalidateCachedCover,
  isCoverFailed,
  resolveCoverHref,
} from "../lib/imageCache";

/**
 * Hook React para renderização instantânea (0ms) de capas via Cache Storage (`gamelauncher-covers-v1`).
 * Fluxo: Memória (0ms) -> Cache Storage Local -> Rede -> Salva no Cache.
 */
export function useImageCache(fileOrUrl, fallbackList = []) {
  const candidates = [fileOrUrl, ...(Array.isArray(fallbackList) ? fallbackList : [fallbackList])]
    .map((item) => resolveCoverHref(item))
    .filter((u, idx, arr) => Boolean(u) && arr.indexOf(u) === idx);

  const [fallbackIdx, setFallbackIdx] = useState(0);
  const candidatesKey = candidates.join("|");
  const activeCandidate = candidates[fallbackIdx] || null;
  const targetUrl = activeCandidate && !isCoverFailed(activeCandidate)
    ? activeCandidate
    : candidates.find((u) => !isCoverFailed(u)) || null;

  const [entry, setEntry] = useState(() => ({
    key: candidatesKey,
    url: targetUrl,
    src: targetUrl ? getCachedCoverSync(targetUrl) : null,
    failed: false,
  }));

  useEffect(() => {
    setFallbackIdx(0);
  }, [candidatesKey]);

  useEffect(() => {
    if (!targetUrl) return undefined;

    const syncHit = getCachedCoverSync(targetUrl);
    if (syncHit) {
      return undefined;
    }

    let cancelled = false;
    getOrFetchCover(targetUrl).then((resolvedBlobUrl) => {
      if (cancelled) return;
      if (resolvedBlobUrl) {
        setEntry({ key: candidatesKey, url: targetUrl, src: resolvedBlobUrl, failed: false });
      }
    });

    return () => {
      cancelled = true;
    };
  }, [targetUrl, candidatesKey]);

  const handleError = useCallback(() => {
    if (!targetUrl) return;
    invalidateCachedCover(targetUrl);
    const nextIdx = candidates.findIndex((u, i) => i > fallbackIdx && !isCoverFailed(u));
    if (nextIdx !== -1) {
      setFallbackIdx(nextIdx);
      return;
    }
    setEntry({ key: candidatesKey, url: targetUrl, src: null, failed: true });
  }, [targetUrl, candidates, fallbackIdx, candidatesKey]);

  if (!targetUrl) {
    return { src: null, failed: false, onError: handleError };
  }

  // Se o cache em memória já possui a imagem (ex: pré-carregada em background), retorna em 0ms.
  // Para URLs http:// (LAN/Tailscale) dentro de WebView https://localhost, aguarda o blob: URL
  // gerado por getOrFetchCover() para evitar onError prematuro de Mixed Content em <img>.
  const memoryHit = getCachedCoverSync(targetUrl);
  const isCurrentUrl = entry.key === candidatesKey && entry.url === targetUrl;
  const failed = isCurrentUrl ? entry.failed : isCoverFailed(targetUrl);
  const isInsecureHttp = /^http:\/\//i.test(targetUrl);
  const src = failed
    ? null
    : memoryHit || (isCurrentUrl ? entry.src : null) || (isInsecureHttp ? null : targetUrl);

  return {
    src,
    isCachedBlob: Boolean(memoryHit || (isCurrentUrl && entry.src)),
    failed,
    onError: handleError,
  };
}
