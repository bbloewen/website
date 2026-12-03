#!/usr/bin/env python3
"""Schreibt die Mitglieder-Kacheln des Club 100 in partner/club-100.html.

Quelle ist data/club100.json, geschrieben von Löwen OS 305 (Tabelle club100_wand,
crm-db Migration 683). Nach der Unterschrift eines Club-100-Vertrags legt 305 das
Mitglied mit Logo und Tagline an, n8n schreibt die JSON per GitHub-API, der Lauf
.github/workflows/club100-veroeffentlichen.yml baut daraus die Seite (Marko 03.12.2026).

Die Kacheln stehen zwischen <!--CLUB100:businessclub-wall--> und
<!--/CLUB100:businessclub-wall--> im Container #businessclub-wall. Die Platzhalter
"Ihr Unternehmen?" haengt weiterhin das Inline-Skript der Seite an.

Aufruf:
  python3 tools/build-club100.py
  python3 tools/build-club100.py --check
"""

import argparse
import json
import re
import sys

from seo_common import REPO, esc, bild_masse

ZIEL = REPO / "partner" / "club-100.html"
DATEN = REPO / "data" / "club100.json"
CONTAINER = "businessclub-wall"


def als_webp(logo):
    """PNG/JPG aus 305 als WebP ablegen (Regel: jedes neue Bild als WebP), sonst unverändert."""
    if not logo.startswith("/") or not re.search(r"\.(png|jpe?g)$", logo, re.I):
        return logo
    quelle = REPO / logo.lstrip("/")
    ziel = quelle.with_suffix(".webp")
    if not ziel.is_file() and quelle.is_file():
        try:
            from PIL import Image
            with Image.open(quelle) as bild:
                bild.save(ziel, "WEBP", quality=90, method=6)
        except Exception:
            return logo
    return "/" + str(ziel.relative_to(REPO)) if ziel.is_file() else logo


def kachel_html(m):
    firma = (m.get("firma") or "").strip()
    url = (m.get("url") or "").strip()
    logo = als_webp((m.get("logo") or "").strip())
    claim = (m.get("claim") or "").strip()
    if logo:
        front = f'<img src="{esc(logo)}"{bild_masse(logo)} alt="{esc(firma)}" loading="lazy" />'
    else:
        front = f'<span class="partner-name">{esc(firma)}</span>'
    # Eyebrow = Firmenname: Aus dem Logo geht der Name nicht immer hervor (Marko 03.12.2026)
    back = f'<span class="partner-tag">{esc(firma) or "Club der 100"}</span>'
    if claim:
        back += f'<span class="partner-desc">{esc(claim)}</span>'
    inner = (f'<div class="partner-tile-inner"><div class="partner-tile-front">{front}</div>'
             f'<div class="partner-tile-back">{back}</div></div>')
    if url.startswith("http"):
        return (f'<a class="partner-tile partner-tile-member" href="{esc(url)}" target="_blank" rel="noopener">'
                f'{inner}</a>')
    return f'<div class="partner-tile partner-tile-member">{inner}</div>'


def ersetze(text, inhalt):
    start, ende = f"<!--CLUB100:{CONTAINER}-->", f"<!--/CLUB100:{CONTAINER}-->"
    block = f"{start}{inhalt}{ende}"
    if start in text and ende in text:
        a = text.index(start)
        b = text.index(ende) + len(ende)
        return text[:a] + block + text[b:]
    # Erster Lauf: alles im Container (bisher von Hand gesetzte Kacheln) wird ersetzt.
    muster = re.compile(r'(<div[^>]*\bid="' + re.escape(CONTAINER) + r'"[^>]*>)(.*?)(\n\s*</div>)', re.S)
    m = muster.search(text)
    if not m:
        raise SystemExit(f"Container id={CONTAINER} nicht gefunden")
    return text[:m.start()] + m.group(1) + "\n        " + block + m.group(3) + text[m.end():]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--check", action="store_true")
    args = ap.parse_args()

    mitglieder = [m for m in json.loads(DATEN.read_text(encoding="utf-8")).get("mitglieder", [])
                  if (m.get("firma") or "").strip()]
    inhalt = "".join(kachel_html(m) for m in mitglieder)

    alt = ZIEL.read_text(encoding="utf-8")
    neu = ersetze(alt, inhalt)
    if neu == alt:
        print(f"  unverändert, {len(mitglieder)} Mitglied(er)")
        return 0
    if args.check:
        print("  zu ändern: partner/club-100.html")
        return 1
    ZIEL.write_text(neu, encoding="utf-8")
    print(f"  geschrieben, {len(mitglieder)} Mitglied(er)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
