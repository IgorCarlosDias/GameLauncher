import React, { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { App as CapApp } from "@capacitor/app";
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  ExternalLink,
  KeyRound,
  MonitorDown,
  MousePointer2,
  ShieldCheck,
  Smartphone,
} from "lucide-react";
import { isNativeApp } from "../../api";
import { haptic } from "../../lib/haptics";
import {
  HOST_DOWNLOAD_LABEL,
  HOST_DOWNLOAD_URL,
  PAIRING_GUIDE_STEPS,
  clampStep,
  resolveSwipe,
} from "../../lib/pairingGuide";
import { useEscapeKey } from "../../hooks/useEscapeKey";
import BrandMark from "../brand/BrandMark";
import "../../styles/pairing-guide.css";

const SAMPLE_CODE = "482-917";
const AXIS_LOCK_PX = 8;
const EDGE_RESISTANCE = 0.35;
const FOCUSABLE = 'button:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])';

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // WebView sem Clipboard API: cópia pelo método antigo
    try {
      const area = document.createElement("textarea");
      area.value = text;
      area.setAttribute("readonly", "");
      area.style.position = "fixed";
      area.style.opacity = "0";
      document.body.appendChild(area);
      area.select();
      const ok = document.execCommand("copy");
      area.remove();
      return ok;
    } catch {
      return false;
    }
  }
}

/* ---------- Ilustrações (mockups em CSS, sem imagens externas) ---------- */

function DownloadArt() {
  return (
    <div className="pguide-art pguide-art--decorative" aria-hidden="true">
      <div className="pguide-art__window">
        <div className="pguide-art__bar">
          <span>Windows</span>
        </div>
        <div className="pguide-art__body pguide-art__body--center">
          <span className="pguide-art__well">
            <MonitorDown size={30} />
          </span>
          <span className="pguide-art__file">GameLauncher-Setup-…-win64.exe</span>
        </div>
      </div>
    </div>
  );
}

function HostCodeArt() {
  return (
    <div className="pguide-art" aria-hidden="true">
      <div className="pguide-art__window">
        <div className="pguide-art__bar">
          <BrandMark size={11} />
          <span>SyncRemote PC</span>
        </div>
        <div className="pguide-art__body">
          <span className="pguide-art__button">
            Vincular Celular (Código 6 dígitos)
            <MousePointer2 size={14} className="pguide-art__cursor" />
          </span>
          <span className="pguide-art__code">{SAMPLE_CODE}</span>
          <span className="pguide-art__hint">Vale por 10 minutos</span>
        </div>
      </div>
    </div>
  );
}

function PhoneArt() {
  return (
    <div className="pguide-art" aria-hidden="true">
      <div className="pguide-art__phone">
        <span className="pguide-art__label">
          <KeyRound size={11} /> Vincular novo PC
        </span>
        <span className="pguide-art__input-row">
          <span className="pguide-art__input">{SAMPLE_CODE}</span>
          <span className="pguide-art__go">Vincular</span>
        </span>
        <span className="pguide-art__ok">
          <Check size={12} /> PC vinculado
        </span>
      </div>
    </div>
  );
}

/* ---------- Guia ---------- */

/**
 * Guia de 3 etapas para instalar o host e vincular o celular.
 * `mode`: "first-run" (aberto sozinho; mostra "Pular guia") ou "manual" (reaberto pela ajuda; "Fechar").
 * `onDismiss(reason)`: "skip" | "close" | "finish" — quem abre decide o que fazer em seguida.
 */
export default function PairingGuide({ mode = "first-run", onDismiss }) {
  const [step, setStep] = useState(0);
  const [dragDx, setDragDx] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [copyState, setCopyState] = useState(""); // "" | "ok" | "fail"

  const dialogRef = useRef(null);
  const viewportRef = useRef(null);
  const gestureRef = useRef(null);
  const suppressClickUntilRef = useRef(0);
  const backActionRef = useRef(() => {});

  const total = PAIRING_GUIDE_STEPS;
  const isFirst = step === 0;
  const isLast = step === total - 1;
  const dismissReason = mode === "manual" ? "close" : "skip";

  const goTo = useCallback(
    (next) => {
      const target = clampStep(next, total);
      if (target === step) return;
      haptic.tick();
      setStep(target);
    },
    [step, total]
  );

  const dismiss = useCallback(() => onDismiss?.(dismissReason), [onDismiss, dismissReason]);
  const finish = useCallback(() => {
    haptic.confirm();
    onDismiss?.("finish");
  }, [onDismiss]);

  // Esc (teclado) fecha; o botão Voltar do Android volta uma etapa e, na primeira, fecha
  useEscapeKey(true, dismiss);
  useEffect(() => {
    backActionRef.current = isFirst ? dismiss : () => goTo(step - 1);
  }, [isFirst, dismiss, goTo, step]);

  useEffect(() => {
    if (!isNativeApp()) return undefined;
    let handle = null;
    let cancelled = false;
    CapApp.addListener("backButton", () => backActionRef.current())
      .then((h) => {
        if (cancelled) h.remove();
        else handle = h;
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      handle?.remove();
    };
  }, []);

  // Foco inicial no diálogo e tela de fundo travada enquanto o guia está aberto
  useEffect(() => {
    dialogRef.current?.focus({ preventScroll: true });
    const root = document.documentElement;
    const previous = root.style.overflow;
    root.style.overflow = "hidden";
    return () => {
      root.style.overflow = previous;
    };
  }, []);

  useEffect(() => {
    if (!copyState) return undefined;
    const timer = setTimeout(() => setCopyState(""), 2600);
    return () => clearTimeout(timer);
  }, [copyState]);

  const onKeyDown = (e) => {
    if (e.key === "ArrowRight") {
      e.preventDefault();
      goTo(step + 1);
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      goTo(step - 1);
    } else if (e.key === "Tab") {
      // Mantém o foco dentro do guia (etapas fora da tela estão inertes)
      const items = [...dialogRef.current.querySelectorAll(FOCUSABLE)].filter(
        (el) => !el.closest("[inert]")
      );
      if (items.length === 0) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (e.shiftKey && (document.activeElement === first || document.activeElement === dialogRef.current)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
  };

  /* Deslize: só trava no eixo X depois de 8px na horizontal; rolagem vertical segue livre. */
  const onPointerDown = (e) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    gestureRef.current = {
      id: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      t: performance.now(),
      axis: null,
      dx: 0,
      dy: 0,
    };
  };

  const onPointerMove = (e) => {
    const g = gestureRef.current;
    if (!g || g.id !== e.pointerId) return;
    const dx = e.clientX - g.x;
    const dy = e.clientY - g.y;
    if (!g.axis) {
      if (Math.abs(dx) < AXIS_LOCK_PX && Math.abs(dy) < AXIS_LOCK_PX) return;
      g.axis = Math.abs(dx) > Math.abs(dy) ? "x" : "y";
      if (g.axis === "x") {
        e.currentTarget.setPointerCapture?.(e.pointerId);
        setDragging(true);
      }
    }
    if (g.axis !== "x") return;
    g.dx = dx;
    g.dy = dy;
    const pastEdge = (isFirst && dx > 0) || (isLast && dx < 0);
    setDragDx(pastEdge ? dx * EDGE_RESISTANCE : dx);
  };

  const endGesture = (e, cancelled = false) => {
    const g = gestureRef.current;
    if (!g || g.id !== e.pointerId) return;
    gestureRef.current = null;
    if (g.axis !== "x") return;
    // O "click" que o navegador dispara ao soltar não deve acionar botões após um arraste
    suppressClickUntilRef.current = performance.now() + 350;
    setDragging(false);
    setDragDx(0);
    if (cancelled) return;
    const delta = resolveSwipe({
      dx: g.dx,
      dy: g.dy,
      width: viewportRef.current?.clientWidth || 360,
      elapsedMs: performance.now() - g.t,
    });
    if (delta) goTo(step + delta);
  };

  const onClickCapture = (e) => {
    if (performance.now() < suppressClickUntilRef.current) {
      e.preventDefault();
      e.stopPropagation();
    }
  };

  async function handleCopyLink() {
    const ok = await copyText(HOST_DOWNLOAD_URL);
    if (ok) haptic.confirm();
    else haptic.warn();
    setCopyState(ok ? "ok" : "fail");
  }

  const slides = [
    {
      id: "download",
      icon: MonitorDown,
      title: "Baixe o Host no PC",
      art: <DownloadArt />,
      body: (
        <>
          <p className="pguide__text">
            No computador com <strong>Windows</strong>, abra o link abaixo, baixe o instalador do{" "}
            <strong>SyncRemote PC Host</strong> (<span className="pguide__mono">GameLauncher-Setup-…-win64.exe</span>)
            e execute-o. A instalação leva menos de um minuto.
          </p>

          <div className="pguide__link">
            <span className="pguide__link-url">{HOST_DOWNLOAD_LABEL}</span>
            <div className="pguide__link-actions">
              <button type="button" className="btn btn-secondary btn-sm" onClick={handleCopyLink}>
                {copyState === "ok" ? <Check size={14} /> : <Copy size={14} />}
                <span>{copyState === "ok" ? "Link copiado" : "Copiar link"}</span>
              </button>
              <a
                className="btn btn-secondary btn-sm"
                href={HOST_DOWNLOAD_URL}
                target="_blank"
                rel="noopener noreferrer"
              >
                <ExternalLink size={14} />
                <span>Abrir</span>
              </a>
            </div>
            <span className="pguide__link-hint" role="status">
              {copyState === "fail"
                ? "Não foi possível copiar. Digite o endereço acima no navegador do PC."
                : "Dica: envie o link para você mesmo e abra no navegador do PC."}
            </span>
          </div>

          <div className="pguide__note">
            <ShieldCheck size={16} aria-hidden="true" />
            <p>
              <strong>O Windows pediu confirmação?</strong> Se aparecer “O Windows protegeu o computador”
              (SmartScreen), é normal em programas novos: clique em <strong>Mais informações</strong> e depois
              em <strong>Executar assim mesmo</strong>.
            </p>
          </div>
        </>
      ),
    },
    {
      id: "code",
      icon: KeyRound,
      title: "Copie o código no executável",
      art: <HostCodeArt />,
      body: (
        <>
          <p className="pguide__text">
            Abra o <strong>SyncRemote PC</strong> no computador (atalho <strong>GameLauncher</strong> no menu
            Iniciar ou ícone ao lado do relógio do Windows).
          </p>
          <p className="pguide__text">
            Na janela principal, clique em <strong>Vincular Celular (Código 6 dígitos)</strong>. O{" "}
            <strong>código de pareamento</strong> aparece em destaque e vale por 10 minutos — se expirar, é só
            gerar outro.
          </p>
        </>
      ),
    },
    {
      id: "link",
      icon: Smartphone,
      title: "Vincule seu celular",
      art: <PhoneArt />,
      body: (
        <>
          <p className="pguide__text">
            Toque em <strong>Digitar código</strong>, informe os 6 dígitos no campo{" "}
            <strong>Vincular novo PC</strong> e toque em <strong>Vincular</strong>.
          </p>
          <p className="pguide__text">
            Em poucos segundos o computador aparece em <strong>PCs Vinculados</strong> e a janela no PC confirma a
            conexão. Não é preciso digitar IP nem senha.
          </p>
        </>
      ),
    },
  ];

  const current = slides[step];

  return createPortal(
    <div
      ref={dialogRef}
      className="pguide"
      role="dialog"
      aria-modal="true"
      aria-labelledby={`pguide-title-${current.id}`}
      tabIndex={-1}
      onKeyDown={onKeyDown}
    >
      <header className="pguide__top">
        <span className="pguide__brand">
          <BrandMark size={14} />
          Como vincular
        </span>
        <button type="button" className="pguide__skip" onClick={dismiss}>
          {mode === "manual" ? "Fechar" : "Pular guia"}
        </button>
      </header>

      <div
        ref={viewportRef}
        className="pguide__viewport"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={(e) => endGesture(e)}
        onPointerCancel={(e) => endGesture(e, true)}
        onClickCapture={onClickCapture}
      >
        <div
          className={`pguide__track${dragging ? " is-dragging" : ""}`}
          style={{ transform: `translate3d(calc(${-step * 100}% + ${dragDx}px), 0, 0)` }}
        >
          {slides.map((slide, index) => {
            const Icon = slide.icon;
            const active = index === step;
            return (
              <section
                key={slide.id}
                className="pguide__slide"
                aria-hidden={!active}
                inert={!active}
                aria-roledescription="etapa"
              >
                <div className="pguide__slide-inner">
                  {slide.art}
                  <span className="pguide__eyebrow">
                    <Icon size={13} aria-hidden="true" />
                    Etapa {index + 1} de {total}
                  </span>
                  <h2 id={`pguide-title-${slide.id}`} className="pguide__title">
                    {slide.title}
                  </h2>
                  {slide.body}
                </div>
              </section>
            );
          })}
        </div>
      </div>

      <footer className="pguide__bottom">
        <div className="pguide__progress">
          <div className="pguide__dots">
            {slides.map((slide, index) => (
              <button
                key={slide.id}
                type="button"
                className={`pguide__dot${index < step ? " is-done" : ""}`}
                aria-label={`Ir para a etapa ${index + 1}: ${slide.title}`}
                aria-current={index === step ? "step" : undefined}
                onClick={() => goTo(index)}
              />
            ))}
          </div>
          <span className="pguide__count" aria-live="polite">
            {step + 1}/{total}
            <span className="sr-only">: {current.title}</span>
          </span>
        </div>

        <div className="pguide__nav">
          <button
            type="button"
            className={`btn btn-secondary pguide__back${isFirst ? " is-hidden" : ""}`}
            onClick={() => goTo(step - 1)}
            disabled={isFirst}
            aria-hidden={isFirst}
          >
            <ChevronLeft size={18} />
            <span>Voltar</span>
          </button>
          {isLast ? (
            <button type="button" className="btn pguide__next" onClick={finish}>
              <KeyRound size={17} />
              <span>Digitar código</span>
            </button>
          ) : (
            <button type="button" className="btn pguide__next" onClick={() => goTo(step + 1)}>
              <span>Próximo</span>
              <ChevronRight size={18} />
            </button>
          )}
        </div>
      </footer>
    </div>,
    document.body
  );
}
