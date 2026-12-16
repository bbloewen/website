#!/usr/bin/env python3
"""Kaderstatistik im Liga-Vergleich auf saison/profis.html (Marko 16.12.2026).

Quelle: Kaderseiten der 2. Basketball Bundesliga (https://www.2basketballbundesliga.de/kader/<Team>),
alle Teams der Staffel ProB Süd. Alter, Größe und Gewicht rechnen wir aus den einzelnen Spielerzeilen,
weil die Liga Spieler ohne Angabe als 0 mitzählt. Liga-Schnitt = Mittel der Teamwerte, uns eingeschlossen.

Daten: data/kaderstatistik.json. Ausgabe: Block zwischen <!--KADERSTATISTIK:auto--> und <!--/KADERSTATISTIK:auto-->.

Aufruf:
  python3 tools/build-kaderstatistik.py             # Block aus den gespeicherten Zahlen bauen (Teil von bauen.sh)
  python3 tools/build-kaderstatistik.py --abrufen   # Zahlen neu von der Liga holen, dann bauen
  python3 tools/build-kaderstatistik.py --check     # schreibt nichts
"""

import html
import json
import re
import subprocess
import sys
from datetime import date
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
DATEN = REPO / "data" / "kaderstatistik.json"
KADER = REPO / "data" / "kader-profis.json"
SEITE = REPO / "saison" / "profis.html"
LIGA = "https://www.2basketballbundesliga.de"
WIR = "563"
START, END = "<!--KADERSTATISTIK:auto-->", "<!--/KADERSTATISTIK:auto-->"
ZEILE = re.compile(r"\|(\d{1,2})\|([^|]+)\|([^|]+)\|(\d\d)\.(\d\d)\.(\d{4})\|\d+\|(?:([\d,]+)\|m\|)?(?:(\d+)\|kg\|)?")


def hole(pfad):
    return subprocess.run(["curl", "-sfL", "-A", "Mozilla/5.0", LIGA + pfad], capture_output=True, timeout=60, check=True).stdout.decode("utf-8", "replace")


def mittel(werte):
    return sum(werte) / len(werte)


def team(nr, heute):
    s = hole("/kader/" + nr)
    t = re.sub(r"<(script|style).*?</\1>", "", s[s.find("<main"):], flags=re.S)
    t = re.sub(r"(\| ?)+", "|", re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", "|", t))))
    block = t[t.index("Letzter Verein", t.index("|Team|")):t.index("* U22")]
    spieler = ZEILE.findall(block)
    if len(spieler) != len(re.findall(r"\d\d\.\d\d\.\d{4}", block)) or len(spieler) < 8:
        sys.exit(f"Team {nr}: Kader nicht vollständig gelesen, nichts geändert.")
    alter = [heute.year - int(j) - ((heute.month, heute.day) < (int(m), int(d))) for _, _, _, d, m, j, _, _ in spieler]
    groesse = [float(x[6].replace(",", ".")) for x in spieler if x[6] > "1"]
    gewicht = [int(x[7]) for x in spieler if x[7] and int(x[7]) > 50]
    return {"spieler": len(spieler), "alter": mittel(alter), "groesse": mittel(groesse), "gewicht": mittel(gewicht), "u22": sum("*" in x[2] for x in spieler)}


def abrufen():
    heute = date.today()
    nummern = list(dict.fromkeys(re.findall(r"(?:/kader/|myteam-)(\d+)", hole("/tabelle-prob-sued/"))))
    if WIR not in nummern or len(nummern) < 10:
        sys.exit("Staffel nicht gelesen, nichts geändert.")
    teams = {n: team(n, heute) for n in nummern}
    daten = {
        "hinweis": "Erzeugt von tools/build-kaderstatistik.py --abrufen, nicht von Hand ändern.",
        "stand": heute.isoformat(), "staffel": "ProB Süd", "teams": len(teams),
        "wir": {k: round(v, 3) for k, v in teams[WIR].items()},
        "liga": {k: round(mittel([t[k] for t in teams.values()]), 3) for k in teams[WIR]},
    }
    DATEN.write_text(json.dumps(daten, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def zahl(v, stellen, einheit=""):
    return f"{v:.{stellen}f}".replace(".", ",") + (f"&nbsp;{einheit}" if einheit else "")


def block(d):
    w, l = d["wir"], d["liga"]
    kacheln = [
        ("Spieler im Kader", zahl(w["spieler"], 0), zahl(l["spieler"], 0)),
        ("Durchschnittsalter", zahl(w["alter"], 1, "Jahre"), zahl(l["alter"], 1, "Jahre")),
        ("Durchschnittsgröße", zahl(w["groesse"], 2, "m"), zahl(l["groesse"], 2, "m")),
        ("Durchschnittsgewicht", zahl(w["gewicht"], 0, "kg"), zahl(l["gewicht"], 0, "kg")),
        ("Spieler unter 22", zahl(w["u22"], 0), zahl(l["u22"], 0)),
    ]
    stand = ".".join(reversed(d["stand"].split("-")))
    return "\n".join(
        ['<dl class="spieler-kennzahlen" style="grid-template-columns:repeat(auto-fit,minmax(150px,1fr))" aria-label="Kaderstatistik im Liga-Vergleich">']
        + [f'  <div style="background:#fff"><dt>{n}</dt><dd>{a}<span class="stat-klein">Schnitt ProB Süd: {b}</span></dd></div>' for n, a, b in kacheln]
        + ["</dl>", f'<p class="t-body-sm stat-quelle" style="margin:-12px 0 28px">Schnitt aller {d["teams"]} Teams der {d["staffel"]}. Quelle: 2. Basketball Bundesliga, Stand {stand}.</p>'])


def main():
    if "--abrufen" in sys.argv:
        abrufen()
    d = json.loads(DATEN.read_text(encoding="utf-8"))
    anzahl = len(json.loads(KADER.read_text(encoding="utf-8"))["spieler"])
    if anzahl != d["wir"]["spieler"]:
        print(f"  Hinweis: {anzahl} Spieler im Kader, {d['wir']['spieler']} in der Kaderstatistik. Bitte mit --abrufen erneuern.")
    alt = SEITE.read_text(encoding="utf-8")
    if alt.count(START) != 1 or alt.count(END) != 1:
        sys.exit("Marker KADERSTATISTIK fehlen in saison/profis.html")
    neu = alt[:alt.index(START) + len(START)] + "\n" + block(d) + "\n" + alt[alt.index(END):]
    if neu == alt:
        print("  Kaderstatistik unverändert")
    elif "--check" in sys.argv:
        sys.exit("  Kaderstatistik nicht aktuell")
    else:
        SEITE.write_text(neu, encoding="utf-8")
        print("  Kaderstatistik geschrieben")


if __name__ == "__main__":
    main()
