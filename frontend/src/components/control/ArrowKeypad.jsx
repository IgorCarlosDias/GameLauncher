import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, CornerDownLeft } from "lucide-react";

/**
 * Bloco de setas em grade 3×3, no formato de um teclado de navegação:
 * Esc · ↑ · Tab / ← · Enter · → / Apagar · ↓ · Espaço.
 */
const KEYS = [
  { key: "escape", label: "Esc", text: "Esc" },
  { key: "up", label: "Seta para cima", Icon: ArrowUp },
  { key: "tab", label: "Tab", text: "Tab" },
  { key: "left", label: "Seta para a esquerda", Icon: ArrowLeft },
  { key: "enter", label: "Enter", Icon: CornerDownLeft, primary: true, toast: "Enter" },
  { key: "right", label: "Seta para a direita", Icon: ArrowRight },
  { key: "backspace", label: "Apagar", text: "Apagar" },
  { key: "down", label: "Seta para baixo", Icon: ArrowDown },
  { key: "space", label: "Espaço", text: "Espaço" },
];

export default function ArrowKeypad({ pcOnline, onSendKey }) {
  return (
    <div className="arrow-keypad" role="group" aria-label="Setas e teclas de navegação">
      {KEYS.map(({ key, label, Icon, text, primary, toast }) => (
        <button
          key={key}
          type="button"
          className={`keycap${primary ? " keycap--primary" : ""}${text ? " keycap--text" : ""}`}
          disabled={!pcOnline}
          aria-label={label}
          onClick={() => onSendKey?.(key, toast)}
        >
          {Icon ? <Icon size={22} strokeWidth={2} aria-hidden="true" /> : text}
        </button>
      ))}
    </div>
  );
}
