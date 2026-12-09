#!/usr/bin/env python3
"""Saisonstatistik der Profis aus dem Liga-Liveticker, für die Spielerseiten.

Anlass (André, 04.12.2026, Idee 10 in 305): Die Spielerseiten hatten „etwas zu wenig Info. Statistiken der Liga
mit einspielen?“ Seit 09.12.2026 holt dieses Skript nach jedem Spiel die Spielerwerte aus dem Liga-Liveticker
und rechnet daraus die Saisonwerte; tools/build-spielerseiten.py zeigt sie als Kasten „Saison 2026/27“.

Quelle: https://live.2basketballbundesliga.de (wie build-spiel-3d.py). Spiel-IDs aus dem Feld "livescore" in
data/heimspiele.json und data/spielplan-saison.json (profisAuswaerts), eingetragen von livescore-ids.py.
Spieler über /init/<id>, Werte über socket.io ("history"). Nachrichten der Form [4, id, team(1=Heim,2=Gast),
spieler_id, 0, nr, punkte, FT-Treffer, FT-Versuche, FT-%, 2er-Treffer, 2er-Versuche, 2er-%, 3er-Treffer,
3er-Versuche, 3er-%, Fouls, Rebounds, Assists, Blocks, Steals, Ballverluste, …, Sekunden, Sekunden gerundet,
Def.-Rebounds, Off.-Rebounds] sind die Boxscore-Zeilen (am 09.12.2026 gegen das Spiel gegen FC Bayern II
geprüft: Punkte = FT + 2×2er + 3×3er, Minuten zusammen 200, Summen = Mannschaftszeile [2, …]).

Abgeschlossene Spiele (Anpfiff mehr als 12 Stunden her) werden einmal geholt und in
data/spielerstatistik/<spiel-id>.json abgelegt (nur die Löwen-Zeilen), danach nie wieder.
Ausgabe: data/spielerstatistik.json, je Spieler (slug aus data/kader-profis.json) Summen und die Spiele.
Netzfehler brechen nichts ab: dann gilt der Stand der abgelegten Spiele.

Aufruf:
  python3 tools/build-spielerstatistik.py
"""

import json
import re
import ssl
import sys
import unicodedata
import urllib.request
from datetime import datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

REPO = Path(__file__).resolve().parent.parent
ABLAGE = REPO / "data" / "spielerstatistik"
AUSGABE = REPO / "data" / "spielerstatistik.json"
BASIS = "https://live.2basketballbundesliga.de"
LOEWEN_TEAM_ID = "563"
TZ = ZoneInfo("Europe/Berlin")
try:  # wie livescore-ids.py: lokal fehlen Python unter macOS oft die Stammzertifikate
    import certifi
    CTX = ssl.create_default_context(cafile=certifi.where())
except ImportError:
    CTX = ssl.create_default_context()


def holen(url, daten=None, timeout=35):
    req = urllib.request.Request(url, data=daten, headers={"User-Agent": "loewen-website/1.0",
                                                           "Content-Type": "text/plain;charset=UTF-8"})
    with urllib.request.urlopen(req, timeout=timeout, context=CTX) as r:
        return r.read().decode("utf-8")


def ticker_verlauf(spiel):
    url = f"{BASIS}/socket.io/?game={spiel}&EIO=4&transport=polling"
    sid = json.loads(holen(url)[1:])["sid"]
    url_s = f"{url}&sid={sid}"
    holen(url_s, b"40")
    holen(url_s)
    holen(url_s, f'42["history","{spiel}"]'.encode())
    for paket in holen(url_s).split("\x1e"):
        if not paket.startswith("42"):
            continue
        try:
            d = json.loads(paket[2:])
        except ValueError:
            continue
        if len(d) > 1 and isinstance(d[1], list) and d[1]:
            yield d[1]


def norm(t):
    t = unicodedata.normalize("NFKD", str(t or "")).encode("ascii", "ignore").decode().lower()
    return re.sub(r"[^a-z]+", " ", t).strip()


def zahl(v):
    return v if isinstance(v, (int, float)) else 0


def spiele_aus_plan():
    """Profi-Spiele mit Liveticker-ID: (id, datum, gegner, heim, anpfiff)."""
    plan = []
    heim = json.loads((REPO / "data" / "heimspiele.json").read_text("utf-8"))["spiele"]
    aus = json.loads((REPO / "data" / "spielplan-saison.json").read_text("utf-8")).get("profisAuswaerts", [])
    for liste, ist_heim in ((heim, True), (aus, False)):
        for s in liste:
            m = re.search(r"/g/(\d+)", s.get("livescore") or "")
            if not m:
                continue
            try:
                anpfiff = datetime.strptime(f'{s["datum"]} {s.get("zeit") or "15:00"}', "%d.%m.%Y %H:%M").replace(tzinfo=TZ)
            except (KeyError, ValueError):
                continue
            plan.append({"id": m.group(1), "datum": anpfiff.date().isoformat(), "gegner": s.get("gegner", ""),
                         "heim": ist_heim, "anpfiff": anpfiff})
    return sorted(plan, key=lambda x: x["anpfiff"])


def spiel_holen(sp):
    ini = json.loads(holen(f"{BASIS}/init/{sp['id']}"))
    loewen = 1 if str(ini["teamA"]["id"]) == LOEWEN_TEAM_ID else 2 if str(ini["teamB"]["id"]) == LOEWEN_TEAM_ID else 0
    if not loewen:
        raise ValueError("kein Löwen-Spiel")
    spieler = ini.get("player", {})
    zeilen, endstand = {}, None
    for n in ticker_verlauf(sp["id"]):
        if n[0] == 4 and len(n) >= 28 and n[2] == loewen:
            zeilen[str(n[3])] = n
        elif n[0] == 1 and len(n) >= 16 and isinstance(n[14], int) and isinstance(n[15], int) and n[14] + n[15] > 0:
            endstand = [n[14], n[15]] if loewen == 1 else [n[15], n[14]]
    aus = []
    for pid, n in zeilen.items():
        p = spieler.get(pid) or {}
        aus.append({"name": p.get("name", ""), "nachname": p.get("sname", ""), "nr": str(n[5]),
                    "sek": zahl(n[24]), "pkt": zahl(n[6]), "ftm": zahl(n[7]), "fta": zahl(n[8]),
                    "zm": zahl(n[10]), "za": zahl(n[11]), "dm": zahl(n[13]), "da": zahl(n[14]),
                    "fouls": zahl(n[16]), "reb": zahl(n[17]), "ast": zahl(n[18]), "blk": zahl(n[19]),
                    "stl": zahl(n[20]), "to": zahl(n[21])})
    if not aus:
        raise ValueError("keine Boxscore-Zeilen")
    return {"spiel": sp["id"], "datum": sp["datum"], "gegner": sp["gegner"], "heim": sp["heim"],
            "endstand": endstand, "quelle": f"{BASIS}/g/{sp['id']}", "spieler": aus}


def zuordnen(kader, z):
    """Tickerzeile → Kader-slug: voller Name, sonst eindeutiger Nachname, sonst Trikotnummer."""
    voll = {norm(s["name"]): s["slug"] for s in kader}
    if norm(z["name"]) in voll:
        return voll[norm(z["name"])]
    nach = [s["slug"] for s in kader if norm(s["name"]).split(" ")[-1] == norm(z["nachname"])]
    if len(nach) == 1:
        return nach[0]
    nr = [s["slug"] for s in kader if str(s.get("nr")) == z["nr"]]
    return nr[0] if len(nr) == 1 else None


def main():
    ABLAGE.mkdir(parents=True, exist_ok=True)
    jetzt = datetime.now(TZ)
    neu = 0
    for sp in spiele_aus_plan():
        datei = ABLAGE / f"{sp['id']}.json"
        if datei.is_file() or sp["anpfiff"] + timedelta(hours=12) > jetzt:
            continue
        try:
            d = spiel_holen(sp)
        except Exception as e:  # Netz oder Format: nächster Lauf versucht es wieder
            print(f"Spiel {sp['id']} ({sp['datum']}): nicht geholt ({e})", file=sys.stderr)
            continue
        datei.write_text(json.dumps(d, ensure_ascii=False, indent=1) + "\n", "utf-8")
        neu += 1

    kader = json.loads((REPO / "data" / "kader-profis.json").read_text("utf-8"))["spieler"]
    spiele = sorted((json.loads(f.read_text("utf-8")) for f in ABLAGE.glob("*.json")), key=lambda d: d["datum"])
    je = {}
    ohne = set()
    for d in spiele:
        for z in d["spieler"]:
            slug = zuordnen(kader, z)
            if not slug:
                ohne.add(z["name"] or z["nr"])
                continue
            if z["sek"] <= 0:
                continue
            je.setdefault(slug, []).append({"datum": d["datum"], "gegner": d["gegner"], "heim": d["heim"],
                                            "endstand": d["endstand"], "quelle": d["quelle"],
                                            **{k: z[k] for k in ("sek", "pkt", "reb", "ast", "stl", "blk", "to", "fouls",
                                                                 "ftm", "fta", "zm", "za", "dm", "da")}})
    if ohne:
        print("Ohne Kader-Zuordnung (nicht gezählt): " + ", ".join(sorted(ohne)), file=sys.stderr)
    stand = max((d["datum"] for d in spiele), default=None)
    ausgabe = {"hinweis": "Erzeugt von tools/build-spielerstatistik.py aus dem Liga-Liveticker, nicht von Hand ändern.",
               "saison": "2026/27", "stand": stand, "spiele_gesamt": len(spiele), "spieler": je}
    text = json.dumps(ausgabe, ensure_ascii=False, indent=1) + "\n"
    if not AUSGABE.is_file() or AUSGABE.read_text("utf-8") != text:
        AUSGABE.write_text(text, "utf-8")
    print(f"Spielerstatistik: {len(spiele)} Spiele ({neu} neu), {len(je)} Spieler.")


if __name__ == "__main__":
    main()
