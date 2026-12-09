# SyncRemote PC — marca

Emblema de pulso e ancoragem em Grafite e Terracota.

| Cor | Hex | Uso |
| --- | --- | --- |
| Grafite Carvão | `#23272D` | Fundo do app, moldura do emblema em superfícies claras |
| Terracota Neutro | `#B84A32` | Destaque, pulso do emblema, ações principais de marca |
| Areia Clara | `#F5F2EC` | Texto sobre grafite, fundo dos ícones, moldura do emblema sobre grafite |

Tipografia: **Inter** (empacotada no app via `@fontsource-variable/inter`).

## Arquivos

- `logo-mark*.svg`: emblema vetorial. `-on-dark` para fundo grafite, `-mono` em uma cor, `-small` com traço mais grosso para 16 a 40 px.
- `generate.py`: gera todos os ícones a partir da geometria do emblema.

## Regenerar os ícones

Requer `rsvg-convert` (librsvg) e Pillow. Na raiz do repositório:

```bash
python3 brand/generate.py
```

O script sobrescreve:

- Android: `mipmap-*/ic_launcher.png`, `ic_launcher_round.png`, `ic_launcher_foreground.png`, `drawable/ic_launcher_monochrome.xml` e `drawable/splash_icon.xml`
- App web/PWA: `frontend/public/favicon.svg`, `logo-mark.svg`, `pwa-192x192.png`, `pwa-512x512.png`, `pwa-maskable-512x512.png` e `apple-touch-icon.png`
- Windows: `app.ico` (16 a 256 px) e `host/GameLauncher.Tray/Assets/tray-dark.ico` / `tray-light.ico` (16 a 48 px)

No app React, o emblema é o componente `frontend/src/components/brand/BrandMark.jsx`, com a mesma geometria.
