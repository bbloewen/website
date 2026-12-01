#!/usr/bin/env python3
"""Baut das Kopfbild der Spenden-Dankesmail: „Vielen Dank.“ mit Konfetti-Kanonen, glitzernd.

Wünsche Marko (01.12.2026):
  * „ein blaues Bild mit Konfetti-Regen, das sich wie eine Konfetti-Kanone bewegt (‚buff‘)
    und glitzert“, ohne Löwenpark-Foto;
  * nicht größer als das bisherige Kopfbild der Dankesmail (kopf-verlauf-logo.jpg, 1200 × 334)
    und mit dem Löwenlogo;
  * Grundlage wie das Kopfbild mit dem schönen Blau und dem Logo rechts (Löwen-Post,
    assets/img/mail/loewen-post/kopf.jpg), darauf „Vielen Dank“ und der Konfettiregen.

Vorgehen:
  1. Aus loewen-post/kopf.jpg (1200 × 400) wird die Schrift links entfernt (der Grund dort ist
     ein ruhiger senkrechter Verlauf und wird spaltenweise von oben nach unten aufgefüllt).
  2. Das Bild wird auf 334 px Höhe verkleinert und links mit dem dunklen Grund auf 1200 px
     verlängert: gleiches Maß wie das bisherige Kopfbild, Logo bleibt rechts.
  3. Konfetti fliegt hinter Logo und Schrift durch (Logo per Maske aus dem Bild ausgeschnitten,
     Schrift wird zuletzt gezeichnet).

Ausgabe: assets/img/mail/spende-danke-konfetti.gif (1200 × 334, in der Mail 600 breit, Endlosschleife).
  * Bewegung geht in Mails nur als animiertes GIF. Outlook (Desktop) zeigt nur das erste Bild,
    deshalb zeigt das erste Bild schon verteiltes Konfetti.
  * Nahtlose Schleife: Alle CYCLE Sekunden schießen beide Kanonen. Simuliert werden vier Zyklen,
    aufgenommen wird der letzte; jedes Teil lebt kürzer als drei Zyklen.
  * Alle Bilder nutzen dieselbe Palette ohne Rasterung: Der Hintergrund bleibt in allen Bildern
    gleich, die Datei klein.
  * Fester Zufallsstartwert: Das Bild sieht nach jedem Neubau gleich aus.

Aufruf: python3 tools/build-konfetti-bild.py [--variante dank|loewenstark] [--ziel datei.gif]
"""

import math
import random
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter, ImageFont

REPO = Path(__file__).resolve().parent.parent
ZIEL = REPO / "assets" / "img" / "mail" / "spende-danke-konfetti.gif"
VORLAGE = REPO / "assets" / "img" / "mail" / "loewen-post" / "kopf.jpg"
SCHRIFT = REPO / "css" / "fonts"

W, H = 600, 167          # Rechenmaß = Anzeigegröße in der Mail
S = 2                    # Bildpunkte je Rechenpunkt: 1200 × 334 wie das bisherige Kopfbild
FPS = 15
CYCLE = 3.0              # Sekunden zwischen zwei Schüssen
ERSTES_BILD = 0.0        # Sekunden nach dem Schuss: erstes Bild (Outlook) = Moment des „Buff“, Schrift frei (Marko 01.12.2026)

ORANGE = (243, 155, 66)      # wie „Post.“ im Löwen-Post-Kopf
WEISS = (255, 255, 255)
GRAU_HELL = (214, 222, 240)
# Texte (Marko 01.12.2026: Eyebrow „Gemeinsam stark“). Titelzeilen: Liste von (Text, Farbe).
VARIANTEN = {
    "dank": {
        "oben": "GEMEINSAM STARK",
        "titel": [[("Vielen ", "weiss"), ("Dank", "orange"), (".", "weiss")]],
        "unten": "für deine Spende an die Basketball Löwen",
    },
    "loewenstark": {
        "oben": "GEMEINSAM STARK",
        "titel": [[("Löwenstarkes", "weiss")], [("Dankeschön", "orange"), (".", "weiss")]],
        "unten": None,
    },
}
VARIANTE = "dank"

FARBEN = [
    (229, 113, 11),   # Orange #E5710B
    (229, 113, 11),
    (246, 190, 134),  # helles Orange
    (255, 255, 255),
    (255, 255, 255),
    (255, 209, 102),  # Gold
    (255, 209, 102),
    (127, 178, 255),  # Hellblau
]

SCHWERKRAFT = 160.0      # px/s² (Rechenmaß)
TEILE_JE_KANONE = 80


def grund_und_maske():
    """Löwen-Post-Kopf ohne Schrift, auf 1200 × 334 gebracht, plus Maske des Logos."""
    v = Image.open(VORLAGE).convert("RGB")
    assert v.size == (1200, 400), v.size
    # 1. Schrift links entfernen: Spalten zwischen Zeile 86 und 306 senkrecht auffüllen
    px = v.load()
    y0, y1 = 86, 306
    for x in range(30, 850):
        a, b = px[x, y0], px[x, y1]
        for y in range(y0 + 1, y1):
            t = (y - y0) / (y1 - y0)
            px[x, y] = tuple(round(a[i] + (b[i] - a[i]) * t) for i in range(3))
    # 2. auf 334 px Höhe, links mit dem dunklen Grund verlängern
    hoehe = H * S
    breite = round(1200 * hoehe / 400)
    klein = v.resize((breite, hoehe), Image.LANCZOS)
    grund = Image.new("RGB", (W * S, hoehe))
    rand = klein.crop((0, 0, 1, hoehe)).resize((W * S - breite, hoehe))
    grund.paste(rand, (0, 0))
    grund.paste(klein, (W * S - breite, 0))
    # 3. Logomaske: Orange und Weiß des Logos, Innenflächen per Füllung von außen
    m = Image.new("L", grund.size, 0)
    gp, mp = grund.load(), m.load()
    for y in range(hoehe):
        for x in range(W * S // 2, W * S):
            r, g, b = gp[x, y]
            orange = r > 170 and g < 175 and b < 110
            weiss = r > 205 and g > 205 and b > 205
            if orange or weiss:
                mp[x, y] = 255
    m = m.filter(ImageFilter.MaxFilter(3))
    ImageDraw.floodfill(m, (0, 0), 128)
    ImageDraw.floodfill(m, (W * S - 1, hoehe - 1), 128)
    ImageDraw.floodfill(m, (W * S - 1, 0), 128)
    m = m.point(lambda val: 0 if val == 128 else 255).filter(ImageFilter.MaxFilter(3))
    return grund, m


def schrift_ebene(v):
    """Schrift als eigene Ebene mit Transparenz (wird nach dem Konfetti aufgelegt)."""
    ebene = Image.new("RGBA", (W * S, H * S), (0, 0, 0, 0))
    d = ImageDraw.Draw(ebene)
    farbe = {"weiss": WEISS, "orange": ORANGE}
    zwei = len(v["titel"]) > 1
    f_oben = ImageFont.truetype(str(SCHRIFT / "lexend-v26-latin-700.ttf"), 19)
    f_titel = ImageFont.truetype(str(SCHRIFT / "lexend-v26-latin-800.ttf"), 64 if zwei else 76)
    f_unten = ImageFont.truetype(str(SCHRIFT / "lexend-v26-latin-300.ttf"), 22)
    zeilenabstand = 70 if zwei else 0
    teile = [("oben", 19 + 14)] + [("titel", (64 if zwei else 76) * 1.05)] * len(v["titel"])
    hoehe_titel = (64 * 1.05 + zeilenabstand) if zwei else 76 * 1.05
    gesamt = 19 + 14 + hoehe_titel + (22 + 24 if v["unten"] else 0)
    y = (H * S - gesamt) / 2 - 10
    x = 64
    d.text((x, y), v["oben"], font=f_oben, fill=ORANGE)
    y += 19 + 14
    for zeile in v["titel"]:
        xx = x
        for text, f in zeile:
            d.text((xx, y - 8), text, font=f_titel, fill=farbe[f])
            xx += d.textlength(text, font=f_titel)
        y += zeilenabstand if zwei else 76 * 1.05
    if zwei:
        y += 64 * 1.05 - zeilenabstand
    if v["unten"]:
        d.text((x, y + 14), v["unten"], font=f_unten, fill=GRAU_HELL)
    return ebene


class Teil:
    def __init__(self, z, kanone, t0):
        links = kanone == 0
        self.t0 = t0
        self.x = (W * 0.04 if links else W * 0.96) + z.uniform(-5, 5)
        self.y = H + 6
        winkel = math.radians(z.uniform(34, 80))
        tempo = z.uniform(280, 560)
        self.k = z.uniform(1.5, 3.2)              # leichte Teile schweben länger
        richtung = 1 if links else -1
        self.vx = math.cos(winkel) * tempo * richtung
        self.vy = -math.sin(winkel) * tempo
        self.farbe = z.choice(FARBEN)
        self.form = z.choices(["rechteck", "kreis", "streifen"], weights=[6, 2, 2])[0]
        self.b = z.uniform(3.5, 6)                # Breite (Rechenmaß)
        self.h = self.b * (2.6 if self.form == "streifen" else z.uniform(0.45, 0.75))
        self.drehung = z.uniform(0, math.tau)
        self.drehtempo = z.uniform(-7, 7)
        self.flip = z.uniform(0, math.tau)
        self.fliptempo = z.uniform(6, 14)
        self.pendel = z.uniform(10, 24)
        self.pendeltempo = z.uniform(1.6, 3.2)
        self.pendelphase = z.uniform(0, math.tau)

    def lage(self, t):
        """Analytische Lösung der gedämpften Bewegung: Lage zur Zeit t (Sekunden nach dem Schuss)."""
        k, g = self.k, SCHWERKRAFT
        e = math.exp(-k * t)
        x = self.x + self.vx / k * (1 - e)
        vt = g / k
        y = self.y + vt * t + (self.vy - vt) / k * (1 - e)
        ein = min(1.0, max(0.0, (t - 0.5) / 0.8))    # Flattern, sobald das Teil langsam wird
        x += ein * self.pendel * math.sin(self.pendeltempo * t + self.pendelphase)
        return x, y


class Regen:
    """Konfetti, das gleichmäßig von oben fällt; nach CYCLE Sekunden ist alles wieder genau gleich."""
    def __init__(self, z):
        self.x0 = z.uniform(0, W)
        self.phase = z.random()
        self.runden = z.choice([1, 1, 2])
        self.farbe = z.choice(FARBEN)
        self.form = z.choices(["rechteck", "kreis", "streifen"], weights=[6, 2, 2])[0]
        self.b = z.uniform(3.2, 5.2)
        self.h = self.b * (2.6 if self.form == "streifen" else z.uniform(0.45, 0.75))
        self.pendel = z.uniform(6, 16)
        self.w_pendel = math.tau * z.choice([1, 2]) / CYCLE
        self.w_flip = math.tau * z.choice([4, 5, 6, 7]) / CYCLE
        self.w_dreh = math.tau * z.choice([-2, -1, 1, 2]) / CYCLE
        self.p0 = z.uniform(0, math.tau)

    def zustand(self, t):
        u = (self.phase + t / (self.runden * CYCLE)) % 1.0
        y = -20 + u * (H + 40)
        x = self.x0 + self.pendel * math.sin(self.w_pendel * t + self.p0)
        return x, y, abs(math.cos(self.w_flip * t + self.p0)), self.w_dreh * t + self.p0


def stern(d, x, y, r, farbe):
    """Vierzackiger Glitzerstern (in Bildpunkten)."""
    d.polygon([(x, y - r), (x + r * 0.22, y - r * 0.22), (x + r, y), (x + r * 0.22, y + r * 0.22),
               (x, y + r), (x - r * 0.22, y + r * 0.22), (x - r, y), (x - r * 0.22, y - r * 0.22)], fill=farbe)


def teil_zeichnen(d, x, y, form, b, h, farbe, flip, dreh):
    hell = 0.55 + 0.45 * flip
    f = tuple(round(c * hell) for c in farbe)
    if form == "kreis":
        r = b * 0.5 * S
        rx = r * max(0.25, flip)
        d.ellipse([x * S - rx, y * S - r, x * S + rx, y * S + r], fill=f)
    else:
        bw = b * 0.5 * S * max(0.18, flip)
        hh = h * 0.5 * S
        c, s = math.cos(dreh), math.sin(dreh)
        d.polygon([(x * S + c * ex - s * ey, y * S + s * ex + c * ey)
                   for ex, ey in ((-bw, -hh), (bw, -hh), (bw, hh), (-bw, hh))], fill=f)
    if flip > 0.985 and farbe != (127, 178, 255):
        stern(d, x * S, y * S, 4.5 * S, WEISS)


def zeichne(t_abs, schuesse, funken, regen, grund, maske, schrift):
    img = grund.copy()
    d = ImageDraw.Draw(img)

    for r in regen:
        x, y, flip, dreh = r.zustand(t_abs)
        teil_zeichnen(d, x, y, r.form, r.b, r.h, r.farbe, flip, dreh)

    # „Buff“: kurze Lichtstrahlen aus beiden Kanonen
    for t0 in schuesse:
        dt = t_abs - t0
        if 0 <= dt < 0.35:
            a = 1 - dt / 0.35
            for kx, richtung in ((W * 0.04, 1), (W * 0.96, -1)):
                for j in range(9):
                    w = math.radians(30 + j * 7.5)
                    innen = (8 + 70 * dt / 0.35) * S
                    aussen = innen + 30 * a * S
                    x1, y1 = kx * S + math.cos(w) * innen * richtung, H * S - math.sin(w) * innen
                    x2, y2 = kx * S + math.cos(w) * aussen * richtung, H * S - math.sin(w) * aussen
                    d.line([(x1, y1), (x2, y2)], fill=WEISS if j % 2 else (255, 209, 102),
                           width=max(1, round(3 * a * S)))

    for t0, teile in schuesse.items():
        dt = t_abs - t0
        if dt < 0:
            continue
        for p in teile:
            x, y = p.lage(dt)
            if y > H + 20 or x < -20 or x > W + 20:
                continue
            flip = abs(math.cos(p.flip + p.fliptempo * dt))
            teil_zeichnen(d, x, y, p.form, p.b, p.h, p.farbe, flip, p.drehung + p.drehtempo * dt)

    for (t0, fx, fy, dauer, groesse) in funken:
        dt = t_abs - t0
        if 0 <= dt < dauer:
            a = math.sin(math.pi * dt / dauer)
            stern(d, fx * S, fy * S, groesse * a * S, WEISS)

    img.paste(grund, (0, 0), maske)          # Logo bleibt vorn
    img.paste(schrift, (0, 0), schrift)      # Schrift bleibt lesbar
    return img


def main():
    import argparse
    ap = argparse.ArgumentParser()
    ap.add_argument("--variante", default=VARIANTE, choices=sorted(VARIANTEN))
    ap.add_argument("--ziel", default=str(ZIEL))
    args = ap.parse_args()
    ziel = Path(args.ziel)
    z = random.Random(20261201)
    grund, maske = grund_und_maske()
    schrift = schrift_ebene(VARIANTEN[args.variante])

    regen = [Regen(z) for _ in range(45)]
    zyklen = 4
    schuesse = {}
    funken = []
    for n in range(zyklen):
        t0 = n * CYCLE
        teile = [Teil(z, k, t0) for k in (0, 1) for _ in range(TEILE_JE_KANONE)]
        schuesse[t0] = teile
        for _ in range(24):
            p = z.choice(teile)
            ts = z.uniform(0.25, 2.2)
            fx, fy = p.lage(ts)
            if 0 < fx < W and 0 < fy < H:
                funken.append((t0 + ts, fx + z.uniform(-8, 8), fy + z.uniform(-8, 8),
                               z.uniform(0.35, 0.7), z.uniform(3, 6)))

    start = (zyklen - 1) * CYCLE
    n_bilder = round(CYCLE * FPS)
    versatz = round(ERSTES_BILD * FPS)
    zeiten = [start + ((i + versatz) % n_bilder) / FPS for i in range(n_bilder)]
    roh = [zeichne(t, schuesse, funken, regen, grund, maske, schrift) for t in zeiten]
    pal = roh[0].quantize(colors=256, method=Image.Quantize.MEDIANCUT)
    bilder = [b.quantize(palette=pal, dither=Image.Dither.NONE) for b in roh]

    ziel.parent.mkdir(parents=True, exist_ok=True)
    bilder[0].save(ziel, save_all=True, append_images=bilder[1:], duration=round(1000 / FPS),
                   loop=0, optimize=True, disposal=1)
    print(f"  {ziel}: {bilder[0].size[0]} × {bilder[0].size[1]}, "
          f"{len(bilder)} Bilder, {ziel.stat().st_size / 1024:.0f} KB")


if __name__ == "__main__":
    main()
