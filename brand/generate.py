#!/usr/bin/env python3
"""
SyncRemote PC - gerador de ativos de marca.

Gera, a partir da geometria do emblema (pulso + ancoragem), todos os icones do
app Android, do PWA do app e do host Windows. Requer `rsvg-convert` e Pillow.

Uso (na raiz do repositorio):
    python3 brand/generate.py
"""
from __future__ import annotations

import io
import os
import subprocess
import tempfile

from PIL import Image

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
RES = os.path.join(ROOT, "frontend", "android", "app", "src", "main", "res")
PUBLIC = os.path.join(ROOT, "frontend", "public")

# Paleta oficial
GRAPHITE = "#23272D"
TERRACOTTA = "#B84A32"
SAND = "#F5F2EC"

# Caixa do emblema no sistema de coordenadas da arte original (1920 px)
EMBLEM_X0, EMBLEM_X1 = 576.0, 1355.0
EMBLEM_Y0, EMBLEM_Y1 = 572.0, 1360.0
EMBLEM_CX = (EMBLEM_X0 + EMBLEM_X1) / 2
EMBLEM_CY = (EMBLEM_Y0 + EMBLEM_Y1) / 2
EMBLEM_SIZE = max(EMBLEM_X1 - EMBLEM_X0, EMBLEM_Y1 - EMBLEM_Y0)


def _geometry(small: bool) -> dict:
    """Caminhos do emblema. `small` engrossa os tracos para 16-40 px."""
    if not small:
        return {
            "frame_w": 50, "pulse_w": 46, "dot_r": 43,
            "top": "M811 966H601V709A112 112 0 0 1 713 597H1218A112 112 0 0 1 1330 709V893",
            "bot": "M1120 966H1330V1223A112 112 0 0 1 1218 1335H713A112 112 0 0 1 601 1223V1038",
            "up": "M811 966L911 752L1021 1178",
            "rise": "M1021 1178L1120 966",
        }
    s, g = 96, 62
    left, right = 576 + s / 2, 1355 - s / 2
    top, bottom = 572 + s / 2, 1360 - s / 2
    r = 137 - s / 2
    yr, yl = 966 - s / 2 - g, 966 + s / 2 + g
    f = lambda v: f"{v:g}"  # noqa: E731
    return {
        "frame_w": s, "pulse_w": 88, "dot_r": 62,
        "top": (f"M811 966H{f(left)}V{f(top + r)}A{f(r)} {f(r)} 0 0 1 {f(left + r)} {f(top)}"
                f"H{f(right - r)}A{f(r)} {f(r)} 0 0 1 {f(right)} {f(top + r)}V{f(yr)}"),
        "bot": (f"M1120 966H{f(right)}V{f(bottom - r)}A{f(r)} {f(r)} 0 0 1 {f(right - r)} {f(bottom)}"
                f"H{f(left + r)}A{f(r)} {f(r)} 0 0 1 {f(left)} {f(bottom - r)}V{f(yl)}"),
        "up": "M811 966L906 770L1021 1170",
        "rise": "M1021 1170L1120 966",
    }


def emblem_svg_body(frame: str, accent: str | None, small: bool = False) -> str:
    """Corpo SVG do emblema. accent=None => monocromatico na cor `frame`."""
    g = _geometry(small)
    if accent is None:
        return (
            f'<g fill="none" stroke="{frame}" stroke-width="{g["frame_w"]}" stroke-linejoin="miter">'
            f'<path d="{g["top"]}"/><path d="{g["bot"]}"/></g>'
            f'<path d="{g["up"]}{g["rise"].replace("M1021 1178", "").replace("M1021 1170", "")}" fill="none" '
            f'stroke="{frame}" stroke-width="{g["pulse_w"]}" stroke-linecap="round" stroke-linejoin="round"/>'
            f'<circle cx="811" cy="966" r="{g["dot_r"]}" fill="{frame}"/>'
            f'<circle cx="1120" cy="966" r="{g["dot_r"]}" fill="{frame}"/>'
        )
    return (
        f'<g fill="none" stroke="{frame}" stroke-width="{g["frame_w"]}" stroke-linejoin="miter">'
        f'<path d="{g["top"]}"/><path d="{g["bot"]}"/></g>'
        f'<path d="M576 966H811" fill="none" stroke="{accent}" stroke-width="{g["frame_w"]}"/>'
        f'<g fill="none" stroke-width="{g["pulse_w"]}" stroke-linecap="round" stroke-linejoin="round">'
        f'<path d="{g["rise"]}" stroke="{frame}"/><path d="{g["up"]}" stroke="{accent}"/></g>'
        f'<circle cx="811" cy="966" r="{g["dot_r"]}" fill="{frame}"/>'
        f'<circle cx="1120" cy="966" r="{g["dot_r"]}" fill="{accent}"/>'
    )


def compose_svg(canvas: float, emblem_size: float, frame: str, accent: str | None,
                small: bool = False, bg: str | None = None, shape: str = "none",
                tile_size: float | None = None, tile_radius: float = 0.22) -> str:
    """SVG quadrado de lado `canvas` com o emblema centralizado ocupando `emblem_size`."""
    k = emblem_size / EMBLEM_SIZE
    tx = canvas / 2 - EMBLEM_CX * k
    ty = canvas / 2 - EMBLEM_CY * k
    parts = [f'<svg xmlns="http://www.w3.org/2000/svg" width="{canvas}" height="{canvas}" '
             f'viewBox="0 0 {canvas} {canvas}">']
    if bg:
        ts = tile_size or canvas
        off = (canvas - ts) / 2
        if shape == "circle":
            parts.append(f'<circle cx="{canvas / 2}" cy="{canvas / 2}" r="{ts / 2}" fill="{bg}"/>')
        elif shape == "rounded":
            rr = ts * tile_radius
            parts.append(f'<rect x="{off}" y="{off}" width="{ts}" height="{ts}" rx="{rr}" fill="{bg}"/>')
        else:
            parts.append(f'<rect width="{canvas}" height="{canvas}" fill="{bg}"/>')
    parts.append(f'<g transform="translate({tx:.4f} {ty:.4f}) scale({k:.6f})">')
    parts.append(emblem_svg_body(frame, accent, small))
    parts.append("</g></svg>")
    return "".join(parts)


def render(svg: str, px: int) -> Image.Image:
    with tempfile.NamedTemporaryFile("w", suffix=".svg", delete=False) as f:
        f.write(svg)
        path = f.name
    try:
        out = subprocess.run(["rsvg-convert", "-w", str(px), "-h", str(px), path],
                             check=True, capture_output=True).stdout
    finally:
        os.unlink(path)
    return Image.open(io.BytesIO(out)).convert("RGBA")


def save_png(img: Image.Image, path: str, opaque: bool = False) -> None:
    os.makedirs(os.path.dirname(path), exist_ok=True)
    if opaque:
        img = img.convert("RGB")
    img.save(path, optimize=True)


def standalone_svg(frame: str, accent: str | None, small: bool = False) -> str:
    vb = "565 566 800 800"
    return (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="{vb}" role="img" aria-label="SyncRemote PC">'
            + emblem_svg_body(frame, accent, small) + "</svg>\n")


# ---------------------------------------------------------------------------
# Android vector drawables (monochrome e splash)
# ---------------------------------------------------------------------------

def android_vector(dp: float, emblem_dp: float, frame: str, accent: str | None, small: bool) -> str:
    g = _geometry(small)
    k = emblem_dp / EMBLEM_SIZE
    tx = dp / 2 - EMBLEM_CX * k
    ty = dp / 2 - EMBLEM_CY * k

    def stroke(d, color, w, cap="butt", join="miter"):
        return (f'        <path android:pathData="{d}" android:strokeColor="{color}" '
                f'android:strokeWidth="{w}" android:strokeLineCap="{cap}" android:strokeLineJoin="{join}" '
                f'android:fillColor="#00000000" />\n')

    def dot(cx, color):
        r = g["dot_r"]
        return (f'        <path android:pathData="M{cx - r},966a{r},{r} 0 1,0 {2 * r},0a{r},{r} 0 1,0 -{2 * r},0" '
                f'android:fillColor="{color}" />\n')

    body = ""
    body += stroke(g["top"], frame, g["frame_w"])
    body += stroke(g["bot"], frame, g["frame_w"])
    if accent is None:
        pulse = g["up"] + "L1120 966"
        body += stroke(pulse, frame, g["pulse_w"], "round", "round")
        body += dot(811, frame) + dot(1120, frame)
    else:
        body += stroke("M576 966H811", accent, g["frame_w"])
        body += stroke(g["rise"], frame, g["pulse_w"], "round", "round")
        body += stroke(g["up"], accent, g["pulse_w"], "round", "round")
        body += dot(811, frame) + dot(1120, accent)
    return (
        '<?xml version="1.0" encoding="utf-8"?>\n'
        '<!-- Gerado por brand/generate.py - nao editar a mao -->\n'
        '<vector xmlns:android="http://schemas.android.com/apk/res/android"\n'
        f'    android:width="{dp:g}dp"\n    android:height="{dp:g}dp"\n'
        f'    android:viewportWidth="{dp:g}"\n    android:viewportHeight="{dp:g}">\n'
        f'    <group android:translateX="{tx:.4f}" android:translateY="{ty:.4f}" '
        f'android:scaleX="{k:.6f}" android:scaleY="{k:.6f}">\n'
        + body +
        '    </group>\n</vector>\n'
    )


def write(path: str, text: str) -> None:
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        f.write(text)


def main() -> None:
    brand = os.path.dirname(os.path.abspath(__file__))

    # 1. SVGs mestre
    write(os.path.join(brand, "logo-mark.svg"), standalone_svg(GRAPHITE, TERRACOTTA))
    write(os.path.join(brand, "logo-mark-on-dark.svg"), standalone_svg(SAND, TERRACOTTA))
    write(os.path.join(brand, "logo-mark-mono.svg"), standalone_svg(GRAPHITE, None))
    write(os.path.join(brand, "logo-mark-mono-light.svg"), standalone_svg(SAND, None))
    write(os.path.join(brand, "logo-mark-small.svg"), standalone_svg(GRAPHITE, TERRACOTTA, True))
    write(os.path.join(brand, "logo-mark-small-on-dark.svg"), standalone_svg(SAND, TERRACOTTA, True))
    write(os.path.join(brand, "logo-mark-small-mono.svg"), standalone_svg(GRAPHITE, None, True))
    write(os.path.join(brand, "logo-mark-small-mono-light.svg"), standalone_svg(SAND, None, True))

    # 2. Android: launcher legado, redondo e foreground adaptativo
    densities = {"mdpi": 1, "hdpi": 1.5, "xhdpi": 2, "xxhdpi": 3, "xxxhdpi": 4}
    for name, m in densities.items():
        d = os.path.join(RES, f"mipmap-{name}")
        legacy = int(48 * m)
        # Legado: bloco areia de 44 dp com cantos arredondados, emblema de 30 dp
        sq = compose_svg(48, 30, GRAPHITE, TERRACOTTA, bg=SAND, shape="rounded", tile_size=44, tile_radius=0.2)
        save_png(render(sq, legacy), os.path.join(d, "ic_launcher.png"))
        rd = compose_svg(48, 28, GRAPHITE, TERRACOTTA, bg=SAND, shape="circle", tile_size=44)
        save_png(render(rd, legacy), os.path.join(d, "ic_launcher_round.png"))
        # Foreground: canvas 108 dp, emblema de 48 dp dentro do circulo seguro de 66 dp
        fg = compose_svg(108, 48, GRAPHITE, TERRACOTTA)
        save_png(render(fg, int(108 * m)), os.path.join(d, "ic_launcher_foreground.png"))

    write(os.path.join(RES, "drawable", "ic_launcher_monochrome.xml"),
          android_vector(108, 48, "#FFFFFFFF", None, small=False))
    # Splash Android 12+ sem fundo de icone: 288 dp, conteudo dentro do circulo de 192 dp
    write(os.path.join(RES, "drawable", "splash_icon.xml"),
          android_vector(288, 140, SAND, TERRACOTTA, small=False))

    # 3. PWA / web do app
    write(os.path.join(PUBLIC, "favicon.svg"),
          compose_svg(64, 46, GRAPHITE, TERRACOTTA, small=True, bg=SAND, shape="rounded", tile_size=64)
          .replace('width="64" height="64" ', ""))
    write(os.path.join(PUBLIC, "logo-mark.svg"), standalone_svg(SAND, TERRACOTTA))
    save_png(render(compose_svg(512, 300, GRAPHITE, TERRACOTTA, bg=SAND), 192),
             os.path.join(PUBLIC, "pwa-192x192.png"), opaque=True)
    save_png(render(compose_svg(512, 300, GRAPHITE, TERRACOTTA, bg=SAND), 512),
             os.path.join(PUBLIC, "pwa-512x512.png"), opaque=True)
    # Maskable: emblema dentro do circulo central de 80% (409 px de 512)
    save_png(render(compose_svg(512, 260, GRAPHITE, TERRACOTTA, bg=SAND), 512),
             os.path.join(PUBLIC, "pwa-maskable-512x512.png"), opaque=True)
    save_png(render(compose_svg(180, 108, GRAPHITE, TERRACOTTA, bg=SAND), 180),
             os.path.join(PUBLIC, "apple-touch-icon.png"), opaque=True)

    # 4. Windows: app.ico (16-256) e icones de bandeja (16-48)
    ico_sizes = [16, 20, 24, 32, 40, 48, 64, 96, 128, 256]
    frames = []
    for s in ico_sizes:
        small = s <= 40
        svg = compose_svg(256, 200 if small else 176, GRAPHITE, TERRACOTTA, small=small,
                          bg=SAND, shape="rounded", tile_size=248, tile_radius=0.2)
        frames.append(render(svg, s))
    ico_path = os.path.join(ROOT, "app.ico")
    frames[-1].save(ico_path, format="ICO", sizes=[(s, s) for s in ico_sizes], append_images=frames[:-1])

    # tray-dark.ico: emblema claro para barra de tarefas escura; tray-light.ico: o inverso
    tray_dir = os.path.join(ROOT, "host", "GameLauncher.Tray", "Assets")
    os.makedirs(tray_dir, exist_ok=True)
    tray_sizes = [16, 20, 24, 32, 40, 48]
    for fname, frame in (("tray-dark.ico", SAND), ("tray-light.ico", GRAPHITE)):
        imgs = [render(compose_svg(256, 252, frame, TERRACOTTA, small=True), s) for s in tray_sizes]
        imgs[-1].save(os.path.join(tray_dir, fname), format="ICO",
                      sizes=[(s, s) for s in tray_sizes], append_images=imgs[:-1])

    print("Ativos de marca gerados.")


if __name__ == "__main__":
    main()
