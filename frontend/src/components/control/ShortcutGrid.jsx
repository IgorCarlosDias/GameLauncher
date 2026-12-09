import { AppWindow, LayoutGrid, MonitorSmartphone, PanelsTopLeft, X } from "lucide-react";

/** Atalhos do Windows em grade de teclas: alternar janelas, área de trabalho, Iniciar, projetar e fechar. */
export default function ShortcutGrid({ pcOnline, onSendKey, onCloseWindow }) {
  const items = [
    { id: "alttab", label: "Alternar janela", hint: "Alt + Tab", Icon: AppWindow, run: () => onSendKey?.("alttab", "Alt + Tab") },
    { id: "wind", label: "Área de trabalho", hint: "Win + D", Icon: LayoutGrid, run: () => onSendKey?.("wind", "Área de trabalho") },
    { id: "win", label: "Menu Iniciar", hint: "Win", Icon: PanelsTopLeft, run: () => onSendKey?.("win", "Menu Iniciar") },
    { id: "winp", label: "Projetar tela", hint: "Win + P", Icon: MonitorSmartphone, run: () => onSendKey?.("winp", "Projetar") },
    { id: "altf4", label: "Fechar janela", hint: "Alt + F4", Icon: X, run: () => onCloseWindow?.(), danger: true },
  ];

  return (
    <div className="shortcut-grid" role="group" aria-label="Atalhos do Windows">
      {items.map(({ id, label, hint, Icon, run, danger }) => (
        <button
          key={id}
          type="button"
          className={`shortcut-key${danger ? " shortcut-key--danger" : ""}`}
          disabled={!pcOnline}
          onClick={run}
        >
          <Icon size={18} aria-hidden="true" />
          <span className="shortcut-key__label">{label}</span>
          <kbd>{hint}</kbd>
        </button>
      ))}
    </div>
  );
}
