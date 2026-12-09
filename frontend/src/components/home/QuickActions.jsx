import { ChevronRight, Cloud, FolderUp, Gamepad2, Gauge, MousePointer2, ShieldCheck } from "lucide-react";
import { haptic } from "../../lib/haptics";

/**
 * Lista de atalhos da tela Início: linhas de comando com ícone, título e descrição curta.
 * Substitui o antigo carrossel paginado; tudo fica visível de uma vez, sem pontos de página.
 */
export default function QuickActions({ pcOnline, onOpenControl, onOpenGames, onOpenFiles, onOpenStats, onOpenCloud, onOpenPairing }) {
  const items = [
    { id: "control", Icon: MousePointer2, title: "Controle do PC", desc: "Trackpad, teclado e mídia", onClick: onOpenControl },
    { id: "games", Icon: Gamepad2, title: "Games", desc: "Biblioteca e continuar jogando", onClick: onOpenGames },
    { id: "files", Icon: FolderUp, title: "Enviar arquivos", desc: "Do celular para o PC", onClick: onOpenFiles, needsPc: true },
    { id: "stats", Icon: Gauge, title: "Tempo de jogo", desc: "Sessões e histórico", onClick: onOpenStats },
    { id: "cloud", Icon: Cloud, title: "Conta e Cloud", desc: "Perfil, saves e sincronização", onClick: onOpenCloud },
    { id: "pairing", Icon: ShieldCheck, title: "PCs e pareamento", desc: "Conexão e dispositivos", onClick: onOpenPairing },
  ];

  return (
    <section className="home-section home-actions" aria-labelledby="quick-actions-title">
      <h2 id="quick-actions-title" className="home-section__title">
        Atalhos
      </h2>
      <ul className="command-list">
        {items.map(({ id, Icon, title, desc, onClick, needsPc }) => {
          const disabled = needsPc && !pcOnline;
          return (
            <li key={id}>
              <button
                type="button"
                className="command-row"
                disabled={disabled}
                onClick={() => {
                  haptic.tap();
                  onClick?.();
                }}
              >
                <span className="command-row__icon" aria-hidden="true">
                  <Icon size={18} />
                </span>
                <span className="command-row__text">
                  <strong>{title}</strong>
                  <small>{disabled ? "Disponível com o PC ligado" : desc}</small>
                </span>
                <ChevronRight size={16} className="command-row__chevron" aria-hidden="true" />
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
