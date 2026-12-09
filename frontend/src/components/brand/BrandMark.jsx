/**
 * Emblema oficial do SyncRemote PC (pulso + ancoragem), desenhado em SVG inline
 * para herdar tamanho e cores do tema. Geometria espelhada de brand/generate.py.
 *
 * variant:
 *  - "on-dark" (padrão): moldura em Areia + pulso em Terracota, para o fundo Grafite do app
 *  - "on-light": moldura em Grafite + pulso em Terracota, para superfícies claras
 *  - "mono": tudo em `currentColor`
 */
const FRAME_TOP = "M811 966H601V709A112 112 0 0 1 713 597H1218A112 112 0 0 1 1330 709V893";
const FRAME_BOTTOM = "M1120 966H1330V1223A112 112 0 0 1 1218 1335H713A112 112 0 0 1 601 1223V1038";
const PULSE_UP = "M811 966L911 752L1021 1178";
const PULSE_RISE = "M1021 1178L1120 966";

const PALETTES = {
  "on-dark": { frame: "var(--brand-sand, #F5F2EC)", accent: "var(--brand-terracotta, #B84A32)" },
  "on-light": { frame: "var(--brand-graphite, #23272D)", accent: "var(--brand-terracotta, #B84A32)" },
  mono: { frame: "currentColor", accent: "currentColor" },
};

export default function BrandMark({ size = 32, variant = "on-dark", title, className, ...rest }) {
  const { frame, accent } = PALETTES[variant] || PALETTES["on-dark"];
  const labelled = Boolean(title);

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="565 566 800 800"
      width={size}
      height={size}
      className={className}
      role={labelled ? "img" : undefined}
      aria-label={labelled ? title : undefined}
      aria-hidden={labelled ? undefined : "true"}
      focusable="false"
      {...rest}
    >
      <g fill="none" stroke={frame} strokeWidth="50" strokeLinejoin="miter">
        <path d={FRAME_TOP} />
        <path d={FRAME_BOTTOM} />
      </g>
      <path d="M576 966H811" fill="none" stroke={accent} strokeWidth="50" />
      <g fill="none" strokeWidth="46" strokeLinecap="round" strokeLinejoin="round">
        <path d={PULSE_RISE} stroke={frame} />
        <path d={PULSE_UP} stroke={accent} />
      </g>
      <circle cx="811" cy="966" r="43" fill={frame} />
      <circle cx="1120" cy="966" r="43" fill={accent} />
    </svg>
  );
}
