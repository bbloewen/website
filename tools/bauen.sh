#!/bin/sh
# Ganze Baukette in der Reihenfolge, in der sie laufen muss.
#
# Die Reihenfolge ist nicht beliebig:
#   1. Seitengeneratoren zuerst — sie schreiben ganze Seiten bzw. Bloecke neu.
#   2. build-partials.py danach, es kopiert Header/Footer in jede Seite.
#   3. build-bildmasse.py NACH allen Generatoren: die schreiben ihre Kacheln ohne
#      width/height zurueck, die Masse muessen also zuletzt drauf.
#   4. build-head-meta.py und build-sitemap.py am Ende, sie lesen Titel,
#      Description und noindex der fertigen Seiten.
#   build-lucide-icons und build-galerie-thumbs stehen vorn: sie erzeugen
#   Dateien (Icon-Buendel, Vorschaubilder), auf die die Seiten dann verweisen.
#
# --check reicht das Flag an alle Skripte weiter (schreibt nichts).
set -e
cd "$(dirname "$0")/.."
F="$1"
for s in build-lucide-icons build-galerie-thumbs build-galerie-html build-dauerkartenpreise \
         build-gameday-hub build-spieltagsinfo build-spieltagsinfo-fragment build-spieltagsseiten build-spielerseiten build-freiplatz-seiten \
         build-basketballevent build-partner-wall build-fanshop build-trainingszeiten-liste build-nachwuchs-spielplan-liste build-news-thumbs build-home-news \
         build-next-game build-team-news build-newsletter-archiv build-freundeskreis build-club100 \
         build-spielplan-liste build-kalender build-news-list build-podcast build-article-nav build-freiplaetze \
         build-community-events build-weiterleitungen build-pressefotos build-pakete build-partials build-bildmasse \
         build-share-images build-head-meta build-sitemap; do
  printf '%s\n' "$s"
  python3 "tools/$s.py" $F
done
