#!/usr/bin/env python3
"""Baut den Hero-Hintergrund der Spendenseiten (spenden.html, spenden-danke.html).

Marko 01.12.2026: eine Dankesseite für Löwenpark- und allgemeine Spenden, ein einheitliches
Hero-Bild, Blauverlauf mit Logo wie die Dankesmail (Kopfbild spende-danke-konfetti.gif, das auf
dem Löwen-Post-Kopf beruht). Hier ohne Schrift und ohne Konfetti: Die Schrift setzt die Seite,
das Konfetti zeichnet js/konfetti.js live darüber.

Aufbau: links dunkles Navy (dort steht die Überschrift), rechts ein Lichtkegel in Markenblau mit
zwei schrägen Lichtstreifen. Das Logo ist NICHT im Bild: Es steht als eigenes Element neben der
Schrift und ist genau so hoch wie der Textblock (Marko 01.12.2026: „auf der gleichen horizontalen
Linie wie die Schrift“), das ginge mit einem Hintergrundbild nicht auf allen Breiten.

Ausgabe: assets/img/spenden-hero-verlauf.webp (1920 × 640)
Aufruf:  python3 tools/build-spenden-hero.py
"""

import math
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter

REPO = Path(__file__).resolve().parent.parent
ZIEL = REPO / "assets" / "img" / "spenden-hero-verlauf.webp"

W, H = 1920, 640
NAVY = (0, 12, 32)
BLAU = (24, 92, 230)


def main():
    # Grund: Navy, nach rechts ein weicher Lichtkegel in Markenblau
    klein_w, klein_h = W // 8, H // 8          # weich rechnen, dann vergrößern
    grund = Image.new("RGB", (klein_w, klein_h))
    px = grund.load()
    cx, cy = klein_w * 0.80, klein_h * 0.45
    for y in range(klein_h):
        for x in range(klein_w):
            dx = (x - cx) / (klein_w * 0.42)
            dy = (y - cy) / (klein_h * 1.1)
            t = max(0.0, 1.0 - math.sqrt(dx * dx + dy * dy))
            t = t ** 1.6
            px[x, y] = tuple(round(NAVY[i] + (BLAU[i] - NAVY[i]) * t) for i in range(3))
    grund = grund.resize((W, H), Image.BICUBIC)

    # zwei schräge Lichtstreifen rechts unten, weich gezeichnet
    streifen = Image.new("L", (W, H), 0)
    d = ImageDraw.Draw(streifen)
    for x0, breite, hell in ((1500, 70, 70), (1700, 40, 55)):
        d.polygon([(x0, H), (x0 + breite, H), (x0 + breite + 260, 0), (x0 + 260, 0)], fill=hell)
    streifen = streifen.filter(ImageFilter.GaussianBlur(28))
    licht = Image.new("RGB", (W, H), (120, 170, 255))
    grund = Image.composite(licht, grund, streifen)

    ZIEL.parent.mkdir(parents=True, exist_ok=True)
    grund.save(ZIEL, "WEBP", quality=86, method=6)
    print(f"  {ZIEL.relative_to(REPO)}: {W} × {H}, {ZIEL.stat().st_size / 1024:.0f} KB")


if __name__ == "__main__":
    main()
