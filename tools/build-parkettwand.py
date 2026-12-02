#!/usr/bin/env python3
"""Baut das Raster der Parkettwand (data/parkettwand.json) aus dem Löwenkopf des Logos.

Marko 02.12.2026: Aus den Parkettstücken unseres alten Hallenbodens entsteht im CATL LÖWENPARK eine Wand,
von Weitem ein Löwenkopf. Auf der Spendenseite ist das ein Rätsel: Die ganze Wandfläche ist grau, jede
Spenderin und jeder Spender ab 100 € färbt ein Stück ein (genau eins je Person, js/parkettwand.js),
erst mit zunehmenden Spenden erkennt man den Löwen.

Maße (Marko 02.12.2026): Stück 40 × 6 cm (nachgemessen), Reihen im Verband (jede zweite Reihe um ein halbes
Stück versetzt), Ziel 1.114 Stücke wie im Konzept „Die Parkettwand“ (Einseiter 24.11.2026; „je mehr Stücke,
umso besser“). Die Kopfgröße wird so gewählt, dass genau ZIEL_STUECKE Stücke herauskommen. Ein Stück gehört
zum Löwen, wenn mehr als ein Fünftel seiner Fläche im Kopf liegt (angeschnittene Randstücke werden gekürzt);
dunkel, wenn davon mehr als die Hälfte Navy ist, sonst Naturholz. Die Wandfläche ist das Rechteck um den Kopf.
Das endgültige Raster der Grafik kann diese Datei später ersetzen (gleiches Format).

Format: { breite, hoehe (Verhältnis), reihen, stuecke: [[reihe, x0, x1, art], …] } mit x in 0…1 der Breite,
art 0 = nur Fläche (bleibt grau), 1 = dunkel, 2 = Naturholz. Aufruf: python3 tools/build-parkettwand.py
"""

import json
from pathlib import Path

from PIL import Image, ImageDraw

REPO = Path(__file__).resolve().parent.parent
LOGO = REPO / "assets" / "logo" / "loewen-logo.webp"
ZIEL = REPO / "data" / "parkettwand.json"

STUECK_B, STUECK_H = 40, 6        # cm, nachgemessen 02.12.2026
ZIEL_STUECKE = 1114                # Stücke im Löwen
SCHWELLE = 0.2                     # Anteil im Kopf, ab dem ein (ggf. gekürztes) Stück dazugehört


def main():
    logo = Image.open(LOGO).convert("RGBA")
    grund = Image.new("RGBA", logo.size, (255, 255, 255, 255))
    grund.alpha_composite(logo)
    bild = grund.convert("RGB").crop((520, 220, 1270, 1020))   # Löwenkopf mit Krone
    W, H = bild.size
    px = bild.load()
    navy = Image.new("L", bild.size, 0)
    npx = navy.load()
    for y in range(H):
        for x in range(W):
            r, g, b = px[x, y]
            if b > 60 and r < 80 and g < 80:
                npx[x, y] = 255
    # Kopf = Navy samt eingeschlossenem weißem Gesicht: alles, was vom Rand aus nicht erreichbar ist
    m = navy.copy()
    for ecke in ((0, 0), (W - 1, 0), (0, H - 1), (W - 1, H - 1)):
        ImageDraw.floodfill(m, ecke, 128)
    mp = m.load()
    kopf = [[mp[x, y] != 128 for x in range(W)] for y in range(H)]
    ys = [y for y in range(H) if any(kopf[y])]
    xs = [x for x in range(W) if any(kopf[y][x] for y in range(0, H, 4))]
    x0, x1, y0, y1 = min(xs), max(xs), min(ys), max(ys)

    kb_px, kh_px = x1 - x0, y1 - y0

    def raster(reihen):
        """Felder einer Kopfgröße mit Anteil im Kopf und Farbe; zugeordnet wird erst nach der Schwelle."""
        ph = kh_px / reihen
        pw = ph * STUECK_B / STUECK_H
        felder = []
        for r in range(reihen):
            x = x0 - (r % 2) * pw / 2
            while x < x1 - 0.01:
                a, b = max(x, x0), min(x + pw, x1)
                ya, yb = y0 + r * ph, y0 + (r + 1) * ph
                n = k = d = 0
                for yy in range(int(ya), int(yb) + 1, 2):
                    for xx in range(int(a), int(b) + 1, 3):
                        if 0 <= xx < W and 0 <= yy < H:
                            n += 1
                            if kopf[yy][xx]:
                                k += 1
                                d += 1 if npx[xx, yy] else 0
                felder.append((r, round((a - x0) / kb_px, 4), round((b - x0) / kb_px, 4),
                               k / n if n else 0, 1 if k and d / k > 0.5 else 2))
                x += pw
        return felder

    # Kopfgröße (Reihen à 6 cm) und Schwelle für angeschnittene Stücke so wählen, dass genau ZIEL_STUECKE
    # herauskommen; bei gleichem Abstand gewinnt die Schwelle, die am nächsten an SCHWELLE liegt
    beste = None
    for reihen in range(90, 115):
        felder = raster(reihen)
        anteile = sorted((f[3] for f in felder if f[3] > 0), reverse=True)
        if len(anteile) < ZIEL_STUECKE:
            continue
        schwelle = (anteile[ZIEL_STUECKE - 1] + (anteile[ZIEL_STUECKE] if len(anteile) > ZIEL_STUECKE else 0)) / 2
        abstand = abs(schwelle - SCHWELLE)
        if beste is None or abstand < beste[0]:
            beste = (abstand, reihen, felder, schwelle)
    _, reihen, felder, schwelle = beste
    # genau ZIEL_STUECKE: die Felder mit dem größten Anteil im Kopf (bei gleichem Anteil das frühere Feld)
    rang = sorted(range(len(felder)), key=lambda i: (-felder[i][3], i))
    im_loewen = set(i for i in rang[:ZIEL_STUECKE] if felder[i][3] > 0)
    stuecke = [[f[0], f[1], f[2], f[4] if i in im_loewen else 0] for i, f in enumerate(felder)]
    wand_h = reihen * STUECK_H
    wand_b = round(wand_h * kb_px / kh_px)

    daten = {
        "_hinweis": "Raster der Parkettwand im CATL LÖWENPARK, gebaut von tools/build-parkettwand.py aus dem Logo. art 0 = Wandfläche ohne Löwen, 1 = dunkel, 2 = Naturholz.",
        "breite": wand_b, "hoehe": wand_h, "reihen": reihen, "stueck": [STUECK_B, STUECK_H],
        "loewenStuecke": sum(1 for s in stuecke if s[3]),
        "stuecke": stuecke,
    }
    ZIEL.write_text(json.dumps(daten, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    print(f"  Schwelle {schwelle:.3f}")
    print(f"  {ZIEL.relative_to(REPO)}: Wand {wand_b} × {wand_h} cm, {reihen} Reihen, {len(stuecke)} Felder, "
          f"davon {daten['loewenStuecke']} im Löwen, {ZIEL.stat().st_size / 1024:.0f} KB")


if __name__ == "__main__":
    main()
