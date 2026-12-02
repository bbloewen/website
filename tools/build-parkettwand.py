#!/usr/bin/env python3
"""Baut das Raster der Parkettwand (data/parkettwand.json) aus dem Löwenkopf des Logos.

Marko 02.12.2026: Aus den Parkettstücken unseres alten Hallenbodens entsteht im CATL LÖWENPARK eine Wand,
von Weitem ein Löwenkopf. Auf der Spendenseite ist das ein Rätsel: Die ganze Wandfläche ist grau, jede
Spenderin und jeder Spender ab 100 € färbt ein Stück ein (genau eins je Person, js/parkettwand.js),
erst mit zunehmenden Spenden erkennt man den Löwen.

Maße wie im Konzept „Die Parkettwand“ (Einseiter 24.11.2026): Stück etwa 30 × 5 cm, Wand 5,0 × 4,7 m,
Reihen im Verband (jede zweite Reihe um ein halbes Stück versetzt). Ein Stück gehört zum Löwen, wenn mehr
als die Hälfte seiner Fläche im Kopf liegt; dunkel, wenn davon mehr als die Hälfte Navy ist, sonst Naturholz.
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

WAND_B, WAND_H = 500, 470          # cm
STUECK_B, STUECK_H = 30, 5         # cm
REIHEN = WAND_H // STUECK_H        # 94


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

    # Wand auf den Kopf legen: Höhe = Kopfhöhe, Breite nach Wandverhältnis, mittig
    kh = y1 - y0
    kb = kh * WAND_B / WAND_H
    mx = (x0 + x1) / 2
    wx0 = mx - kb / 2
    ph = kh / REIHEN
    pw = kb * STUECK_B / WAND_B

    stuecke = []
    for r in range(REIHEN):
        x = wx0 - (r % 2) * pw / 2
        while x < wx0 + kb - 0.01:
            a, b = max(x, wx0), min(x + pw, wx0 + kb)
            ya, yb = y0 + r * ph, y0 + (r + 1) * ph
            n = k = d = 0
            for yy in range(int(ya), int(yb) + 1, 2):
                for xx in range(int(a), int(b) + 1, 3):
                    if 0 <= xx < W and 0 <= yy < H:
                        n += 1
                        if kopf[yy][xx]:
                            k += 1
                            d += 1 if npx[xx, yy] else 0
            art = 0
            if n and k / n > 0.5:
                art = 1 if d / k > 0.5 else 2
            stuecke.append([r, round((a - wx0) / kb, 4), round((b - wx0) / kb, 4), art])
            x += pw

    daten = {
        "_hinweis": "Raster der Parkettwand im CATL LÖWENPARK, gebaut von tools/build-parkettwand.py aus dem Logo. art 0 = Wandfläche ohne Löwen, 1 = dunkel, 2 = Naturholz.",
        "breite": WAND_B, "hoehe": WAND_H, "reihen": REIHEN,
        "loewenStuecke": sum(1 for s in stuecke if s[3]),
        "stuecke": stuecke,
    }
    ZIEL.write_text(json.dumps(daten, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    print(f"  {ZIEL.relative_to(REPO)}: {len(stuecke)} Felder, davon {daten['loewenStuecke']} im Löwen, "
          f"{ZIEL.stat().st_size / 1024:.0f} KB")


if __name__ == "__main__":
    main()
