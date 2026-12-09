import { BarChart3, Gamepad2, House, MousePointer2, SlidersHorizontal } from "lucide-react";

/** Destinos principais (barra lateral no desktop); a barra de abas mobile usa os mesmos ícones. */
export const NAV_TABS = [
  { id: "library", label: "Início", Icon: House },
  { id: "games", label: "Games", Icon: Gamepad2 },
  { id: "remote", label: "Controle", Icon: MousePointer2 },
  { id: "stats", label: "Tempo", Icon: BarChart3 },
  { id: "settings", label: "Ajustes", Icon: SlidersHorizontal },
];
