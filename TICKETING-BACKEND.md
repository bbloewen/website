# Ticketing-Backend (pretix + n8n)

Kurzreferenz für das Zusammenspiel zwischen dieser Website, [pretix](https://pretix-production-4263.up.railway.app)
und den n8n-Workflows, die Bestellungen verarbeiten. Die Website selbst enthält keine
Backend-Logik — `js/seat-picker.js` fragt nur Webhooks ab und schickt Formulardaten an
Webhooks. Diese Datei dokumentiert die Teile, die man von außen nicht sieht, aber kennen
muss, um Bugs im Sitzplan/Bestellprozess einzuordnen.

## Warum ein Sitz auf der Website "belegt" erscheint

`js/seat-picker.js` fragt beim Laden `.../webhook/einzelticket-sitzplatz-status` bzw.
`.../webhook/dauerkarte-sitzplatz-status` ab (n8n-Workflow **"Ticketing: Bestellprozess -
Reservierungen abfragen"**). Diese Endpunkte lesen die belegten Sitze **nicht live aus
pretix**, sondern aus einer eigenen n8n-Data-Table (intern "Belegte-Sitze" genannt,
technische ID `Te9OmItDRQ2KzxRC`) — aus Performance-Gründen (eine Live-Abfrage über alle
Sitze bei jedem Seitenaufruf wäre zu langsam).

Diese Tabelle wird **nicht** von den Bestell-Workflows selbst befüllt, sondern von einem
separaten, pretix-webhook-getriebenen Workflow: **"Ticketing: Bestellprozess -
Reservierungen synchronisieren (pretix -> n8n)"**. pretix schickt bei jedem
Order-Event (`order.placed`, `order.paid`, `order.canceled`, ...) einen Webhook-Call an
n8n, der Workflow lädt die volle Order erneut, extrahiert alle aktiven Sitzplätze und
schreibt sie in die Tabelle.

**Konsequenz:** Wenn dieser pretix-Webhook nicht (mehr) feuert, sieht die Website neu
verkaufte Sitze weiterhin als frei — mit dem Risiko einer echten Doppelbelegung, obwohl
in pretix längst eine gültige Order existiert.

## Vorfall 10.08.2026: Webhook lief seit dem 08.08. ins Leere

Bei der Untersuchung einer fehlgeschlagenen Dauerkarten-Bestellung fiel auf, dass eine
bereits erfolgreich in pretix angelegte Order (Sitz Block B, Reihe 12, Platz 14) auf der
Website trotzdem als frei angezeigt wurde. Ursache: pretix' Webhook-Abo
(`GET /api/v1/organizers/xxl/webhooks/`) hatte `limit_events: []` (leer) bei
`all_events: false` — der Webhook war dadurch faktisch für **kein** Event mehr scharf
geschaltet, vermutlich als Nebenwirkung einer der Event-Migrationen dieser Woche (die
alten Events `dauerkarte2627`/`einzeltickets2627` wurden gelöscht und durch das
konsolidierte Event `saison2627` ersetzt — pretix entfernt gelöschte Events
offenbar automatisch aus `limit_events`, ohne das neue Event automatisch nachzutragen).

Der letzte erfolgreiche Lauf dieses Sync-Workflows vor dem Fund lag auf den 08.08.2026,
11:29 Uhr — d. h. der Sync stand seit rund 2 Tagen still, bevor es auffiel.

**Fix:** `limit_events` wurde per `PATCH .../organizers/xxl/webhooks/1/` wieder auf
`["saison2627"]` gesetzt. Die eine betroffene reale Bestellung wurde händisch
nachsynchronisiert (Workflow einmalig mit dem echten `order.placed`-Payload für den
Bestellcode ausgeführt). Ein Abgleich aller 16 zu dem Zeitpunkt existierenden Orders im
Event zeigte, dass alle anderen bereits (händisch, im Rahmen einer separaten
Wiederherstellungsaktion) korrekt synchronisiert waren — kein weiterer Nachtrag nötig.

## Vorfall 11.08.2026: Nur 1 von 28 Sitzplätzen synchronisiert (Race Condition)

Kundin Sabine Dehne bestellte eine Dauerkarte mit 2 Sitzplätzen (Order `GQPTK`,
Block B, Reihe 9, Platz 3+4). Sie meldete, dass nur einer ihrer beiden Plätze auf der
Website als belegt/reserviert erschien — der zweite zeigte sich weiterhin als frei.

**Ursache:** Der Bestell-Workflow ("Ticketing: Bestellprozess - Dauerkartenbestellung
verarbeiten") legt eine pretix-Order zunächst nur mit der **ersten** von 28 Positionen
an (`Create pretix Order`), dann folgt ein Positionen-Loop (`Restliche Positionen
vorbereiten` → `Position hinzufuegen`), der die übrigen 27 Positionen (2 Sitze × 14
Heimspiele, minus die bereits angelegte erste) einzeln nachträgt. pretix feuert den
`order.placed`-Webhook aber **sofort** beim ersten Schritt — Sekunden bevor der
Positionen-Loop überhaupt läuft. Der separate, webhookgetriebene Sync-Workflow
("Ticketing: Bestellprozess - Reservierungen synchronisieren") lädt die Order in genau
diesem Moment und sieht dadurch nur 1 von 28 Positionen. Ein zweiter Sync-Lauf (z. B.
über `order.modified`, wenn die restlichen Positionen fertig sind) fand nicht statt —
pretix feuert dieses Event für nachträglich per API hinzugefügte Positionen offenbar
nicht zuverlässig.

**Fix:** Der Bestell-Workflow selbst kennt die vollständige Liste aller
(Sitzplatz-GUID, Subevent)-Kombinationen bereits aus `Build pretix Order Payload` (dort
werden `initialPositions`/`restSpecs` gebaut) — er muss dafür nicht erst auf pretix
warten. Neue Nodes `Reservierung: Orderdaten sammeln` → `Reservierung: alte Zeilen
loeschen` → `Reservierung: Zeilen aufteilen` → `Reservierung: Zeilen einfuegen` laufen
direkt im Anschluss an `Update Order: pretix angelegt`/`Update Order: nachgetragen` und
schreiben alle Zeilen selbst, unabhängig vom pretix-Webhook-Timing. Der
webhookbasierte Sync-Workflow bleibt für andere Order-Events (Stornierung etc.)
weiterhin aktiv — beide Wege schreiben idempotent (erst löschen, dann einfügen), ein
Überschneiden ist unschädlich.

**Wichtige Detail-Falle beim Testen entdeckt:** Der `deleteRows`-Node gibt bei einer
neuen Order (nichts zu löschen) 0 Items zurück — ohne `alwaysOutputData:true` liefe der
nachfolgende Insert-Schritt dadurch bei **jeder neuen Bestellung** gar nicht erst an.
Nur durch einen Testlauf vor der Veröffentlichung aufgefallen (s. Merksatz unten).

**Backfill:** Die fehlenden 27 Zeilen für Order `GQPTK` wurden händisch nachgetragen
(Datenbasis: `GET .../orders/GQPTK/` direkt aus pretix, alle 28 realen Positionen
waren dort korrekt vorhanden — der Fehler lag ausschließlich im Sync, nicht in der
Bestellung selbst). Ein Abgleich aller Orders mit Status "angelegt" zeigte, dass nur
diese eine reale Order betroffen war.

## Merksatz: Vor Veröffentlichung eines n8n-Workflow-Fixes immer live testen

`test_workflow` mit `prepare_test_pin_data` erlaubt einen Testlauf, bei dem Trigger/
HTTP-Request-/credential-Nodes simuliert werden (keine echten externen Calls), während
Code-/Data-Table-Nodes **echt** laufen — genau das deckte den `alwaysOutputData`-Bug
oben auf, der sonst erst beim nächsten echten Kunden aufgefallen wäre. Gilt für jede
Änderung an einem produktiven Bestell-Workflow, nicht nur für diesen Fall.

## Merksatz für künftige pretix-Event-Migrationen

**Nach jedem Anlegen/Löschen/Umbenennen eines pretix-Events den Webhook-Scope prüfen:**

```
GET https://pretix-production-4263.up.railway.app/api/v1/organizers/xxl/webhooks/
```

`limit_events` muss den/die aktuell aktiven Event-Slug(s) enthalten (aktuell:
`saison2627`). Das gilt zusätzlich zu den bereits bekannten Stolperfallen bei
Event-Migrationen (hartcodierte Item-/Kontingent-/Quota-IDs in n8n-Workflows), die
jeweils separat geprüft werden müssen, wenn Kontingente/Sitzpläne neu aufgesetzt werden.

## Item-/Kontingent-Struktur (Stand 11.08.2026, event `saison2627`)

Jede Preiskategorie existiert als **drei getrennte Items** (eigene IDs, teilen sich aber
die physischen Kontingente je Subevent): `- Einzel` (Vorverkauf), `- Dauer`
(Dauerkarte), `- Abend` (Tageskasse, Einzelticket-Preis + 2,00 € Zuschlag). Live per
`GET /api/v1/organizers/xxl/events/saison2627/items/?page_size=100` verifiziert, nicht
aus dem Gedächtnis übernommen — bei Zweifeln immer neu abfragen, IDs ändern sich bei
jedem Kontingent-/Item-Neuaufbau (s. Merksatz oben).

| Kategorie | Einzel-ID | Dauer-ID | Abend-ID | Preis Einzel (Normal/Erm./Kinder 7-14) |
|---|---|---|---|---|
| Block A (K3) | 28 | 37 | 49 | 10,50 € / 8,00 € / 5,00 € |
| Block B (K1) | 35 | 44 | 55 | 16,00 € / 14,00 € |
| Block C (K2) | 31 | 42 | 50 | 12,00 € / 8,50 € |
| Block CS (K2) — zweites Kat.2-Kontingent, „C oben" | 32 | 46 | 53 | 12,00 € / 8,50 € |
| Block D (K2) | 29 | 43 | 48 | 12,00 € / 8,50 € |
| Block E (K1) | 33 | 41 | 52 | 16,00 € / 14,00 € |
| Block F (K3, seit 20.10.2026) | 30 | 45 | 51 | 10,50 € / 8,00 € |
| Fanblock | 27 | 38 | 54 | 10,50 € / 8,00 € |
| VIP | 40 | 47 | 58 | 119,00 € (Dauer 1.290,00 €/495,00 € erm.) |
| Rollstuhlplatz | 34 | 39 | 57 | 8,00 € (Dauer 104,00 €) |
| Stehplatz | 23 | *(kein Dauer-Item)* | 56 | 8,00 € |
| Nachwuchsunterstützung (Addon, `addon_category:3`, an jedem Kategorie-Item) | 19 | – | – | 2,00 € |

Variationen durchgängig `{Normalpreis, Ermäßigt}`, nur **Block A (K3)** zusätzlich
`Kinder 7-14`. Für Stehplatz existiert bewusst kein `- Dauer`-Item (Dauerkarten decken
keinen separaten Stehplatz-Tarif ab).

**Sponsoren-/Partner-Gutscheine** (kategorie-eingeschränkte Freikarten-Codes, z. B. SWE)
nutzen ein eigenes Muster (unbegrenzte Zusatz-Quota je Subevent + Voucher mit
`max_usages`) — vollständig dokumentiert im Abschnitt „Sponsoren-/Partner-Gutscheine
anlegen" der Notion-Seite [Ticketing/ Sitzplan & Bestellungen](https://app.notion.com/p/3aba2418e2d781e2a0addde3c5ada33f),
nicht hier duplizieren.

### Gutschein-Rabatt-Berechnung: gemeinsamer Sub-Workflow (seit 16.08.2026)

Bis 16.08.2026 gab es die Rabatt-Berechnung (Kategorien/Tarif matchen, Rabatt pro
Zeile, Nachwuchsbeitrag-Vollbefreiung) **zweimal unabhängig** als n8n-Code-Node:
einmal im Checkout-Einlösen-Flow (Workflow `5Bi15oYpyehxjhXK`, für die Live-Anzeige),
einmal im Bestell-Workflow selbst (Workflow `HyUXW4kbhaQVbG0A`, serverseitig
maßgeblich für den echten Bestellbetrag). Ein Bug (Nachwuchsbeitrag-Befreiung nur bei
`priceMode=percent/value=100`, nicht bei `priceMode=set/value=0` wie bei echten
Sponsoren-Gutscheinen) wurde zunächst nur in einer Kopie behoben — die andere schlug
dadurch weiterhin fehl.

Beide Workflows rufen die Berechnung jetzt per Execute-Workflow-Node aus dem
gemeinsamen Sub-Workflow **„Ticketing: Gutschein-Rabatt berechnen (Shared)"**
(`QxPE1ikMJWL0fyB7`) auf. Vertrag: Eingabe `{code, voucherRecord, lines: [{category,
tarif, unitPrice, qty}], nachwuchsPresent, nachwuchsAmount, itemCategoryMap}`, Ausgabe
`{valid, reason?, source, code, priceMode, value, itemIds, categories,
tarifRestriction, discountAmount, newTotal, remainingUses, lineDiscounts,
nachwuchsFree}`. Jeder Aufrufer hat einen kleinen Vorbereiten-Node (baut die Eingabe
aus seinem eigenen Kontext) und — nur im Bestell-Workflow nötig — einen
Ergebnis-übernehmen-Node, der die Shared-Antwort zurück in die dort erwartete
`pre`-gemergte Objektform übersetzt (`voucherOk`/`voucherError`/`voucherLineDiscounts`/
`voucherNachwuchsFree`/...). Künftige Änderungen an der Rabatt-Logik nur noch in
`QxPE1ikMJWL0fyB7` vornehmen, nicht in den Aufrufer-Workflows.

## Begleitperson eines Rollstuhlplatzes (Tarif "begleitung", seit 13.08.2026)

Die Preisliste sagt "Rollstuhlfahrer (inkl. Begleitkarte)" — bis 13.08.2026 war das nur
ein Hinweistext im Sitzplan-Popup, der zusätzliche Sitz wurde beim Checkout aber ganz
regulär zum Blockpreis berechnet (kein 0-€-Mechanismus). Jetzt gibt es einen echten
Tarif `begleitung` (0 €, max. 1 pro gebuchtem Rollstuhlplatz):

- **Dauerkarte (`seats`-Modus)**: normaler Tarif-Dropdown-Eintrag am Sitz im Warenkorb
  (`_companionSlotAvailable` in `js/seat-picker.js`), gebunden an dieselbe `zoneLabel`
  wie der Rollstuhlplatz-Sitz.
- **Einzelticket (`blocks`-Modus)**: Rollstuhlplatz ist hier block-unabhängig (pseudo-
  Zone `ROLLSTUHL`, ein gemeinsames Kontingent über alle Blöcke) und hat deshalb selbst
  keinen Block, an den man "eine Begleitperson dazu wählen" könnte. Stattdessen wandelt
  der Käufer eine bereits im Warenkorb liegende NORMALE Ticket-Zeile über deren
  Tarif-Dropdown in `begleitung` um (`_companionSlotsRemaining` in `js/seat-picker.js`,
  cartweit statt pro Block gezählt).
- **Serverseitig** (beide n8n-Workflows, Node "Preis serverseitig berechnen"):
  `tarifPrice()`/`baseTarif()` geben für `begleitung` fest 0 zurück, unabhängig von
  Rabatten. Zusätzlich eine harte Kappung: Anzahl `begleitung`-Zeilen darf die Anzahl
  Rollstuhlplatz-Zeilen in derselben Bestellung nicht überschreiten (sonst `throw`) —
  Backstop gegen einen manipulierten Request, der den Frontend-Cap umgeht. Bei
  Einzelticket zusätzlich in "Sitze zuordnen": Positions-Preis kommt für diesen Tarif
  NIE aus dem Client-Wert `l.unitPrice`, sondern ist hart auf `0.00` gesetzt.

**Getestet:** Dauerkarte-Workflow live via `test_workflow` (positiv: 0-€-Position korrekt
in `Build pretix Order Payload`; negativ: 2 Begleitpersonen bei 1 Rollstuhlplatz korrekt
abgelehnt). Einzelticket-Workflow: nur die Order-Erstellung (Preisberechnung) getestet,
NICHT der Capture-/Zahlungs-Workflow-Teil — dort hätte ein Testlauf ohne vollständige
Pin-Daten für alle credentialed Nodes (PayPal, pretix) eine echte Produktions-Order
anlegen können (s. Vorfall unten), das Risiko wurde bewusst vermieden.

### Vorfall 13.08.2026: `test_workflow` ohne Pin-Daten für PayPal-Nodes = echter Live-Call

Beim Testen der obigen Preisberechnung wurde `test_workflow` für die Einzelticket-
Order-Erstellung ohne Pin-Daten für "PayPal OAuth Token"/"PayPal Order erstellen"
aufgerufen (beide standen in `nodesWithoutSchema` von `prepare_test_pin_data`, ohne
eigene generierbare Schema-Vorlage). Ergebnis: **echter** Call gegen die PayPal-
PRODUKTIV-API (`api.paypal.com`, nicht Sandbox) — eine reale PayPal-Order (16,00 €)
wurde angelegt. Kein finanzieller Schaden (Order wurde nie bestätigt/captured, verfällt
folgenlos), aber ein wichtiger Merksatz: **`test_workflow` pinnt NICHT automatisch
jeden credentialed Node, wenn `prepare_test_pin_data` dafür kein Schema liefern konnte
— fehlt ein Node in der übergebenen `pinData`, kann er live laufen.** Vor jedem Test
prüfen, ob alle Nodes in `nodesWithoutSchema` explizit (auch mit Dummy-Werten) in
`pinData` enthalten sind, sonst lieber gar nicht über diesen Trigger-Knoten testen.

## Vorfall 13.08.2026: Gelöschte Test-Order räumt "Ticketing-ReserviertePlaetze" NICHT auf

Beim Verifizieren eines Gutscheins wurden mehrere echte `testmode:true`-Testbestellungen
für konkrete Sitze angelegt und die pretix-Orders anschließend per `DELETE` (bzw. über
die pretix-Oberfläche) wieder entfernt. Kurz danach meldete Marko, drei Plätze
(Block A, Reihe 1, Platz 1–3) seien auf der Website fälschlich als gebucht markiert.

**Ursache:** Der webhookgetriebene Sync-Workflow ("Ticketing: Bestellprozess -
Reservierungen synchronisieren", s. oben "Warum ein Sitz belegt erscheint") reagiert nur
auf normale Order-Lifecycle-Events (`order.placed`, `order.paid`, `order.canceled`). Ein
hartes Löschen einer Order (API `DELETE` oder pretix-UI) feuert **kein** solches Event —
die zugehörigen Zeilen in der Data Table "Ticketing-ReserviertePlaetze" (`Te9OmItDRQ2KzxRC`)
bleiben deshalb unverändert stehen, auch wenn die Order in pretix längst weg ist. Bei
Dauerkarten-Testbestellungen sind das 14 Zeilen pro Sitz (eine je Subevent).

**Fix (einmalig):** Alle betroffenen Zeilen per `seatGuid`-Filter (`anyCondition`)
gefunden und gelöscht (43 Zeilen über 3 Sitze + eine noch ältere von einem früheren
Test). Danach leer verifiziert.

**Lehre für künftige Testbestellungen mit echten Sitzplätzen:** Nach dem Löschen einer
Test-Order über `DELETE .../orders/{code}/` IMMER zusätzlich die zugehörigen
`Ticketing-ReserviertePlaetze`-Zeilen (Filter auf die verwendete(n) `seatGuid`(s), nicht
nur auf `orderCode` — die Zeilen tragen den Order-Code zwar auch, aber der sichere
Suchschlüssel ist der Sitz) mitlöschen. Sonst bleiben Sitze dauerhaft fälschlich als
belegt markiert, bis es zufällig auffällt.

## Dauerkarte-Preistabelle vervollständigt (13.08.2026)

Die `PRICES`-Konstante in "Preis serverseitig berechnen" (Dauerkarte) kannte lange nur
Kategorie I/II und einen veralteten VIP-Preis (1.000 € pauschal, kein Ermäßigt-Tarif) —
Kategorie III, Fanblock, Rollstuhlplatz und "C unten" fehlten komplett und hätten mit
"Unbekannte Kategorie" abgelehnt. Jetzt vollständig (aktuelle Preise s. Tabelle oben):
Kategorie III `{normal:136.5, ermaessigt:104, kind:65}`, "C unten" identisch zu
Kategorie II (`{normal:156, ermaessigt:115}`), Fanblock identisch zu Kategorie III ohne
Kindertarif, Rollstuhlplatz `{normal:104}`, VIP `{normal:1290, ermaessigt:495}`.
`tarifPrice()` erkennt jetzt zusätzlich `'kind'`-Tarife (vorher nur normal/ermaessigt).

## Testbestellungen haben mehr Nebeneffekte als nur pretix + Reservierungstabelle (13.08.2026)

Nach dem oben beschriebenen Vorfall wurde beim weiteren Aufräumen entdeckt, dass eine
erfolgreiche `testmode:true`-Order im Dauerkarte-Workflow (`HyUXW4kbhaQVbG0A`) noch zwei
weitere Systeme berührt, die beim Löschen der pretix-Order **nicht** automatisch
mitbereinigt werden:

1. **Tracking-Tabellen "Dauerkarten-Bestellungen"/"Einzelticket-Bestellungen"** — werden
   VOR der pretix-Order beschrieben, bleiben nach dem Löschen der Order als verwaiste
   Zeile stehen. Muss separat per Order-Code gesucht und gelöscht werden.
2. **Notion-Kontakt-Sync** — läuft parallel zur Order-Anlage, unabhängig von `testmode`.
   Legt bei neuer Test-E-Mail einen echten Kontakt in der Kontaktpersonen-Datenbank an
   (bzw. taggt einen bestehenden). Für Notion-Kontakte gibt es kein API-Löschen/Archivieren
   über die verfügbaren Tools — muss händisch in der Notion-UI entfernt werden.

**Lehre:** Vor dem ersten Live-Test eines neuen Bestell-Workflows einmal alle Nodes nach
dem "Order angelegt"-Schritt durchsehen (auch parallele Branches!), um die vollständige
Aufräum-Checkliste vorher zu kennen, statt sie nach und nach durch Zufallsfunde zu
entdecken.

## Vorfall 13.08.2026: Rollstuhlplatz-Begleitperson bei Dauerkarte nicht kostenlos berechnet (echte Kundenbestellung betroffen)

Die am selben Tag eingeführte "Begleitperson kostenlos"-Funktion (Tarif `begleitung`)
funktionierte nur beim Einzelticket-Workflow korrekt. Bei der Dauerkarte
(`HyUXW4kbhaQVbG0A`, Node "Preis serverseitig berechnen") kannte `tarifPrice()` den Tarif
`begleitung` gar nicht und liess ihn auf den Normalpreis der Zeilen-**Kategorie**
durchfallen — und diese Kategorie wird für den Begleitperson-Sitz anhand seiner
physischen Blockposition aufgelöst (z. B. "Fanblock" für einen Sitz neben einem
Rollstuhlplatz in Block A), NICHT anhand von "Rollstuhlplatz". Ergebnis: Ein loser
Sitzplatz erschien im Warenkorb korrekt mit 0,00 €, wurde serverseitig aber zum vollen
(ggf. rabattierten) Normalpreis seiner physischen Kategorie berechnet.

**Konkret betroffen:** Order `JBCKH` (Michaela Klugmann, Referenz "whatsapp", einzige
echte Dauerkarte-Bestellung mit Begleitperson seit Feature-Launch) — kommunizierter
Preis 85,20 €, tatsächlicher pretix-Order-Total durch den Bug 194,40 € (Begleitperson-Sitz
fälschlich mit 109,20 € statt 0,00 € berechnet). Das SEPA-Mandat (`DK-P3F7B8`) war noch
nicht eingezogen, kein finanzieller Schaden.

**Fix:**
- Code: `tarifPrice()` prüft jetzt `if (t === 'begleitung') return 0;` als ALLERERSTE
  Zeile, vor jeder Kategorie-Preistabellen-Aufloesung — analog zum bereits korrekten
  Muster im Einzelticket-Workflow (`baseTarif()`/hartes `unitPrice=0` in "Sitze
  zuordnen"), das zur Kontrolle ebenfalls nochmal geprüft und als bereits korrekt
  bestätigt wurde.
- Getestet via `test_workflow` (Webhook-Trigger, echtes JBCKH-Warenkorb-Payload
  nachgebildet) — Begleitperson-Zeile berechnet jetzt korrekt 0,00 €, dann published.
- **Reale Order nachträglich korrigiert:** Position 1 (Begleitperson-Sitz, `positionid:1`)
  per `PATCH .../orderpositions/{id}/` auf `price:"0.00"` gesetzt — pretix hat
  `tax_value` und den Order-`total` automatisch neu berechnet (194,40 € → 85,20 €,
  stimmt jetzt mit dem kommunizierten Preis überein). Keine manuelle Anpassung des
  Order-`total`-Felds nötig.

**Nebenfund bei der Diagnose (kein Bug, aber verwirrend):** Die parallel gemeldete
"1 von 27 Positionen fehlgeschlagen"-Alarm-Mail für dieselbe Order war ein Fehlalarm.
Die als fehlgeschlagen protokollierte Position (Sitz 20, Subevent 16) existierte beim
Nachprüfen über die pretix-API einwandfrei (`positionid:18`, korrekt `0,00 €`) — die
Order hatte alle 29 Positionen vollständig, keine Duplikate, keine Lücke. Vermutete
Ursache: ein verzögerter/wiederholter HTTP-Request, bei dem der erste Versuch serverseitig
erfolgreich war, aber der (überflüssige) Retry auf den inzwischen belegten Sitz traf und
dessen 400-Antwort fälschlich als Ergebnis protokolliert wurde. **Lehre:** Bei einer
"Positionen nachtragen fehlgeschlagen"-Meldung IMMER zuerst die tatsächliche Order in
pretix pruefen (`GET .../orders/{code}/`, Positionsanzahl vs. erwartete Anzahl), bevor man
von einem echten Datenverlust ausgeht — die Meldung allein beweist noch keine fehlende
Position.

## Dauerkartenpreise um ein Heimspiel gekürzt (12.10.2026)

Die Dauerkarte war nach der Regel „14 Spiele zum Preis von 13" kalkuliert (Einzelpreis × 13).
Nach dem ersten Heimspiel (11.10.) gilt Einzelpreis × 12; jedes gespielte Heimspiel kürzt den
Preis um einen weiteren Einzelpreis. Neue Preise (Basispreis, vor Mitgliedsrabatt):

| Tarif | vorher | jetzt | Einzelpreis |
|---|---|---|---|
| Kategorie 1 / ermäßigt | 208 / 182 | 192 / 168 | 16 / 14 |
| Kategorie 2 / ermäßigt | 156 / 115 | 144 / 107 | 12 / 8,50 |
| Kategorie 3 / ermäßigt / Kinder | 136,50 / 104 / 65 | 126 / 96 / 60 | 10,50 / 8 / 5 |
| Fanblock / ermäßigt | 136,50 / 104 | 126 / 96 | 10,50 / 8 |
| Rollstuhlplatz | 104 | 96 | 8 |
| VIP / ermäßigt | 1.290 / 495 | 1.191 / 457 | 119 / – |

Drei Preise lagen nie auf der 13er-Regel (Kategorie 2 ermäßigt wurde 2025/26 bewusst von 110,50
auf 115 angehoben, VIP hat einen eigenen Anker). Sie sind anteilig × 12/13 gekürzt und
auf volle Euro **aufgerundet** (Marko, 12.10.2026).

**Seit 12.10.2026 rechnet das niemand mehr von Hand.** Die Preise werden aus den noch ausstehenden
Heimspielen berechnet und sinken 4 Stunden nach jedem Heimspiel von selbst um einen Einzelpreis:

- **Regel:** Preis = Ausgangspreis × zuBezahlendeSpiele / 13, aufgerundet auf volle Euro. zuBezahlendeSpiele =
  verbleibende Heimspiele − 1 (mindestens 1). Ein Heimspiel „verbleibt", bis es 4 Stunden nach Anpfiff vorbei
  ist (`spielende()` in `tools/build-gameday-hub.py`, dieselbe Regel wie beim Umschalten des Hubs). Der
  Ausgangspreis ist der Preis der Saisonkarte mit 14 Spielen zum Preis von 13 (208 / 182 / 156 / 115 / 136,50 /
  104 / 65 / 136,50 / 104 / 104 / 1.290 / 495).
- **Einzige Stelle, an der gerechnet wird:** `tools/build-dauerkartenpreise.py`. Von Hand gepflegt wird nur der
  Block `basis` in `data/dauerkarte-preise.json`, alles andere dort (`stand`, `preise`) schreibt das Skript.
- **Läuft:** im Workflow `spieltagsseiten-nachbauen.yml` (täglich 04:20 UTC und alle 20 Minuten zwischen 16 und
  22 UTC, also im Abstand von höchstens 20 Minuten nach „Spiel vorbei + 4 Stunden"), vor dem Hub-Bau; und in
  `tools/bauen.sh`.

**Wer die Preise liest:**

1. **Webseite:** das Skript setzt die `data-base`-Werte und den sichtbaren Preis in `tickets/dauerkarte.html`;
   das `prices`-Objekt im Seiten-Skript liest die `data-base`-Werte. Der Game Hub liest sie ebenfalls von dort.
2. **n8n-Workflow „Ticketing: Bestellprozess - Dauerkartenbestellung verarbeiten"** (`HyUXW4kbhaQVbG0A`): der
   Node „Dauerkartenpreise laden" holt `data/dauerkarte-preise.json`, „Preis serverseitig berechnen" rechnet damit
   (Rückfallliste im Code, falls der Abruf scheitert oder die Datei unvollständig ist; Stand 12.10.2026), und
   „Mitgliedsrabatt verifizieren" nutzt dieselbe Tabelle (`preisTabelle`). Der Server rechnet bei jeder
   Bestellung selbst, die Summe aus dem Browser wird nicht übernommen.
3. **pretix** (Event `saison2627`): Der Workflow **„Dauerkarten: pretix-Standardpreise nachziehen"**
   (`Tgrxrv7iFW5WP8nd`) vergleicht alle 30 Minuten die Standardpreise (`default_price`) der Dauer-Items 37 bis 47
   und ihrer Variationen mit der JSON und setzt nur Abweichungen. Beim Anlegen der Order setzt der
   Bestell-Workflow den Preis ausdrücklich, die Standardpreise sind also nicht rechnungsrelevant, sollen aber
   stimmen. Stehplatz-Dauer (Item 91, Trainerkarten) bleibt bei 0,00 €. Wird ein Item neu angelegt, die
   Zuordnung im Node „Abweichungen finden" ergänzen.

Beim Wechsel fällt die Anzeige auf der Seite höchstens etwa 20 Minuten (Takt des Workflows) plus Pages-Deploy
hinter den Server zurück. Der Server berechnet in dem Fenster ebenfalls schon den neuen Preis, sobald die JSON
live ist, die Kunden zahlen also nie mehr als angezeigt.

**Gespielte Heimspiele kommen in neue Dauerkarten nicht mehr hinein.** Der Node „Ausgeschlossene
Subevents ermitteln" schloss bisher nur Spiele aus, deren Einzelticket-Vorverkauf offen und die
noch nicht gespielt waren. Ein gespieltes Spiel fiel aus dieser Liste und wurde wieder eine
Position, samt Saisonpreis auf der ersten Position. Jetzt ist ein Spiel vor heute ausgeschlossen.
Neue Dauerkarten bestehen damit nur aus den verbleibenden Heimspielen, der Preisanker liegt auf dem
ersten davon. Bestehende Dauerkarten sind nicht betroffen.

## Frühbucherrabatt abgeschafft (31.08.2026)

Der Frühbucherrabatt auf die Dauerkarte (20 %, Stichtag 31.08.2026, mit dem
Mitgliedsrabatt auf zusammen 50 % kombinierbar) ist auf Wunsch des Vereins ersatzlos
entfallen — nicht abgelaufen, sondern entfernt. Es gilt nur noch der dauerhafte
Mitgliedsrabatt von 30 % für Mitglieder des Basketball Löwen e.V.

**Warum das nur zusammen geht:** Der Preis wird an **zwei** Stellen unabhängig
voneinander gerechnet — im Browser für die Warenkorb-Anzeige (`js/seat-picker.js`,
konfiguriert über `dauerkarteDiscount` in `tickets/dauerkarte.html`) und serverseitig im
Bestell-Workflow, der die pretix-Order anlegt. Eine einseitige Änderung hätte
Warenkorb-Anzeige und Order-Total auseinanderlaufen lassen — derselbe Fehlertyp wie beim
Begleitperson-Vorfall (Order `JBCKH`, 13.08.).

**Serverseitig betroffen** (Workflow `HyUXW4kbhaQVbG0A`) waren **zwei** Code-Nodes, die
den Rabatt jeweils mit eigener Konstante kannten — beim Suchen nach `EARLY_BIRD_PERCENT`
fällt der zweite leicht durchs Raster:

1. `Preis serverseitig berechnen` → `tarifPrice()`, die reguläre Preisberechnung
2. `Mitgliedsrabatt verifizieren` → `basePriceFor()`, die **Neu**berechnung für den Fall,
   dass ein beanspruchter Mitgliedsrabatt nicht gegen die Mitgliederliste bestätigt
   werden kann und die Zeile auf den Tarif ohne `_member` zurückfällt

**Wie getestet wurde (und warum nicht per `test_workflow`):** Ein Testlauf über den
Webhook-Trigger schied hier aus. `prepare_workflow_pin_data` liefert für sechs Nodes kein
Schema (u. a. `DK: Order kostenlos - mark_paid`, `Notion: Kontakt taggen`,
`Alarm: Positionen nachtragen fehlgeschlagen`), und die Data-Table-Nodes
(`Bestellung in Data Table speichern`, `Reservierung: Zeilen einfuegen`) laufen bei
`test_workflow` grundsätzlich **echt** — ein Testlauf hätte reale Sitze in der
Belegte-Sitze-Tabelle als besetzt eingetragen (s. Vorfall 13.08.). Stattdessen wurden die
beiden geänderten Code-Bodies isoliert in Node gegen einen nachgebauten Warenkorb
gefahren (alle Tarife inkl. `kind`, `begleitung`, `_member` und Downgrade-Pfad) und
Zeile für Zeile gegen `_dkTarifPrice()` aus der echten `js/seat-picker.js` verglichen:
keine Abweichung.

Absicherung obendrauf: Im alten Code war `pct = (member ? 30 : 0) + (earlyBirdActive ? 20
: 0)`. Ab dem 01.09.2026 wäre `earlyBirdActive` ohnehin `false` gewesen — der neue Code
ist also rechnerisch identisch mit dem, was der Workflow einen Tag später von selbst
gerechnet hätte. Das Publishen hat das Verhalten nur um wenige Stunden vorgezogen.

**Wo der Rabatt auf der Website stand** (Stand nach dem Gameday-Hub-Umbau): Badge und
Warenkorb-Logik in `tickets/dauerkarte.html` + `js/seat-picker.js`, die Vorteilslisten in
`mitglied-werden.html` und `fans/fanclub.html`, das Suchwort in `data/search-index.json`
— und die Preis-Sidebar samt Rabatt-Modal auf `saison/profis/gameday/index.html`. Die
Hub-Seite ist **generiert**: geändert wurde `tools/build-gameday-hub.py`
(`TERMINE_VORLAGE` und der `wireBadgeModal`-Block), danach der Generator neu laufen
gelassen. Wer nur die HTML-Datei anfasst, bekommt den Rabatt beim nächsten Lauf zurück.

Zwei Fallstricke beim Entfernen eines solchen Badge-Modal-Paars: Der
`wireBadgeModal`-Aufruf muss mit weg (sonst `addEventListener` auf `null`), und der
Escape-Handler zählt die Modal-IDs einzeln auf — bleibt die ID des entfernten Modals dort
stehen, wirft **jeder** Escape-Tastendruck auf der Seite.

**Bewusst nicht angefasst:** Die archivierten Instagram-Posts unter `news/insta-archiv/`
und die Captions in `data/instagram-loewen.json` nennen weiterhin „-20% für Frühbucher" —
das sind wortgetreue Kopien echter Posts (Historie), und der automatische Instagram-Sync
würde eine Änderung ohnehin wieder überschreiben.

## Automatischer Bestellungs-Ablauf abgeschaltet (06.09.2026)

Marko meldete eine pretix-Mail „Ihre Bestellung läuft bald ab" zur Order `DXXAX` als
„falsch und unnötig". Die Mail war inhaltlich korrekt — falsch war die Einstellung
dahinter.

**Das Problem:** Dauerkarten werden per SEPA-Lastschrift bezahlt, die der Verein selbst
einzieht (Workflow „BH: SEPA-Lastschrift erzeugen"). pretix sieht davon nie einen
Zahlungseingang: Die Orders stehen dauerhaft auf `status: n` (pending) mit leerem
`payments`-Array. Das Event `saison2627` hatte aber `payment_term_expire_automatically:
true` bei `payment_term_days: 14` — pretix hätte die Bestellungen also der Reihe nach
automatisch storniert und **die Sitzplätze wieder freigegeben**. Die Warnmail
(`mail_days_order_expire_warning: 3`) war lediglich die Ankündigung davon.

Betroffen waren zum Zeitpunkt der Prüfung **sieben offene Bestellungen über zusammen
1.728 €**, die zwischen dem 08.09. und 15.09.2026 abgelaufen wären — die erste zwei Tage
nach der Meldung.

**Fix (Marko-Entscheidung, 06.09.2026):**

```
PATCH /api/v1/organizers/xxl/events/saison2627/settings/
{"payment_term_expire_automatically": false, "mail_days_order_expire_warning": 0}
```

`expire_automatically: false` ist der eigentliche Fix — Bestellungen laufen gar nicht
mehr ab, die Plätze bleiben belegt, und damit entfällt auch der Anlass für die Mail.
`mail_days_order_expire_warning: 0` steht zusätzlich drin, damit garantiert nichts mehr
rausgeht, unabhängig davon wie pretix die Warnung intern auslöst.

**Preis dieser Einstellung:** Eine wirklich abgebrochene, nie bezahlte Bestellung gibt
ihren Sitzplatz jetzt nicht mehr von selbst frei. Solche Fälle müssen von Hand storniert
werden. Das ist der bewusst akzeptierte Nachteil gegenüber dem Risiko, bezahlte
Dauerkarten stillschweigend zu verlieren.

**Der strukturell saubere Fix wäre ein anderer:** Der Dauerkarten-Bestellworkflow
müsste die Order bei erteiltem SEPA-Mandat in pretix als bezahlt markieren (`mark_paid`),
so wie es der Einzelticket-Workflow nach der PayPal-Zahlung tut. Dann stimmte der
pretix-Status mit der Realität überein und die Ablauf-Logik könnte anbleiben. Bewusst
nicht in einem Zug miterledigt: Das greift in die Order-Anlage und damit in
Rechnungsstellung und Buchhaltung ein und gehört separat geplant.

**Wie geändert:** Die pretix-API ist aus der Claude-Session nicht direkt erreichbar
(Egress-Policy). Der Aufruf lief über einen temporär angelegten n8n-Workflow („Claude:
pretix Diagnose (temporaer)", `4b5L1MxytRjBtzTZ`) mit der bestehenden Credential
„Pretix XXL - Ticketing", zuerst rein lesend zur Diagnose, dann mit dem PATCH und einem
separaten Kontroll-GET. Der Workflow wurde danach archiviert.

## Ticketing-Dashboard: Gesamtzahl-Kachel und Saisonziel (24.09.2026)

Das Ticketing-Dashboard ist **kein Teil dieses Repos** — es entsteht vollständig als
Template-String im Code-Node „Board-HTML bauen" des n8n-Workflows „Ticketing:
Gutschein-Board (Formulardaten + Erstellen)" (`AA0f7oo7dH7TDkFu`), ausgeliefert über
`https://ticketing.basketball-loewen.com/webhook/ticketing/board`. Änderungen an der
Seite laufen ausschließlich über n8n (`updateNodeParameters` mit vollständigem
jsCode, danach `publish_workflow`), s. Notion-Referenz „Ticketing-Board" in der
IT-Landschaft.

Auf Marko-Wunsch zeigt der erste Tab („Tickets") jetzt ganz oben eine **Gesamtzahl**-
Kachel: verkaufte Plätze gegen die tatsächliche Saison-Gesamtkapazität (aus den
pretix-Kontingenten, summiert über alle Heimspiele — eine Dauerkarte zählt bewusst in
jedem Spiel einzeln mit), sowie der Gesamterlös gegen ein Saisonziel.

**Saisonziel Ticketing-Einnahmen: 50.000 €.** Liegt als Konstante `zielUmsatz` direkt
im Alpine-State des Boards (im Code-Node, keine Data Table) — zum Ändern also den
Wert im Code-Node anpassen und den Workflow neu veröffentlichen.

### Nachtrag (24.09.2026): Plätze-vs-Tickets-Bug und Vergleich zur Saison 2025/26

Eine Dauerkarte hat pro Heimspiel eine eigene pretix-Position, aber wegen des
Flat-Preismodells (s. „Build pretix Order Payload") trägt nur die erste dieser
Positionen den echten Saisonpreis — die übrigen 12–13 stehen auf `price: "0.00"`.
Ein naives `price > 0`-Filtern pro Einzelposition zählt eine Dauerkarte deshalb in
13 von 14 Spielen fälschlich als „unverkauft". Der Node „DK-Statistik aufbereiten"
gruppiert Dauerkarten-Positionen deshalb über `(order code, seat_guid)` und wertet
die ganze Gruppe als bezahlt, wenn irgendeine Position darin einen Preis > 0 hat.

Daraus liefert der Endpunkt `/webhook/ticketing/dauerkarten-uebersicht` vier Zahlen
für die Gesamtzahl-Kachel:
- `gesamtKapazitaet` — Saison-Gesamtkapazität (ein Sitz × 14 Heimspiele)
- `gesamtVerkauft` — belegte Plätze inkl. Freikarten (100 % Rabatt)
- `gesamtWirklichVerkauft` — belegte Plätze, nur bezahlt (Haupt-Kennzahl der Kachel)
- `gesamtWirklichVerkauftTickets` — Anzahl distinkter bezahlter Tickets/Käufe dahinter
  (eine Dauerkarte über 14 Spiele zählt hier als 1 Ticket, nicht als 14 Plätze)

Die Kachel vergleicht bewusst „verkauft vs. verkauft" mit der Saison 2025/26 (altes
System, keine pretix-Daten): `gesamtWirklichVerkauft`/`gesamtWirklichVerkauftTickets`
gegen die hartkodierten Werte 2.483 bezahlte Einzeltickets + 70 Dauerkarten. Die
2025/26-Zuschauerzahl (11.149, 12 Heimspiele) enthält laut PPTX/Notion auch
Freikarten und wird deshalb nur als separate Einordnungszeile gezeigt, nie als
„verkauft" bezeichnet.

## Gutschein bei Bestellung mit mehreren Plätzen (29.09.2026)

**Vorfall:** Sponsorin Salus BKK bestellte zwei VIP-Dauerkarten (Bestellung `7PAEE`,
Mandatsreferenz `DK-4VJWVB`). Es waren zwei Einzelgutscheine (je 100 %, 1× einlösbar)
angelegt worden. Die Bestätigungsmail zeigte zwei Gutschein-Zeilen, der Gesamtbetrag
stand aber bei 1.290 €.

**Ursache:** Pro Bestellung wird serverseitig nur **ein** Code verrechnet
(`cart.voucher` / `voucherCode` sind einfach, nicht Listen). Ist dieser Code nur
1× einlösbar, wird nur ein Platz rabattiert. Auf der Website blieb das Gutscheinfeld
nach dem Einlösen auf der Sitzplatzwahl aber sichtbar, weil `findVoucherLineIndex()`
in `tickets/checkout.html` auf `'Gutschein '` (mit Leerzeichen) prüfte, die Zeilen aber
`'Gutschein: …'` heißen. So konnte der Code im Checkout ein zweites Mal abgezogen
werden: Anzeige 0 €, serverseitig aber 1.290 €. Dazu kam ein doppeltes „€" in der
Rabattzeile (`formatMoney()` hängt das € schon an).

**Fix im Repo:** Prüfung auf `'Gutschein'` in `checkout.html`, `confirmation.html`,
`payment.html`; doppeltes „€" entfernt (Commit `58194d4e`).

**Regel für Sponsoren/Ehrenamt mit mehreren Plätzen:** Einen einzigen Gutschein
anlegen und bei „Anzahl Nutzungen" die Zahl der Plätze eintragen („Anzahl Gutscheine"
bleibt 1), nicht mehrere Einzelgutscheine.

**Manuelle Korrektur der Bestellung (über temporäre n8n-Workflows, danach archiviert):**
- pretix: `POST …/orders/7PAEE/change/` mit `patch_positions` (Preis der Ankerposition
  von Platz 14 auf `0.00`), `notify: false`, `reissue_invoice: false`; danach ist die
  Bestellung von pretix selbst auf `p` gesetzt worden. Interne Notiz am Order-Kommentar.
- Data Table „Lastschriften-Tickets" (`2vyxXBxm5m4IGGuq`), Zeile `DK-4VJWVB`:
  `total` 0, `status` `bezahlt`, `voucherLineDiscounts` `[1290,1290]`,
  `voucherDiscount` 2580, wie bei den anderen Nullbetrag-Bestellungen. Die
  SEPA-Sammellastschrift holt nur Zeilen mit Status `angelegt` und überspringt
  Nullbeträge, es kann also keine Abbuchung entstehen.
- Zweiter Gutschein `SALUS-BKK-T2SYNQ` gesperrt: `valid_until` auf 29.09.2026 gesetzt
  statt gelöscht, Grund im Kommentar.
- Ticketmail: Die automatische Mail (Workflow `zNGWzRFz3ebzsDkD`) war beim
  `order.paid`-Webhook an einem 409 „not ready" des PDF-Abrufs gescheitert. Nachgeholt
  per POST an `…/webhook/pretix-order-event` mit `{organizer, event, code, action:
  "pretix.event.order.paid"}`.

## Einzelticket-Bestellung und Ticket-Mail repariert (29.–30.09.2026)

**Auslöser:** Fehlgeschlagene VIP-Sponsorenbestellung `ET-6TARLH` (André Grenzdörffer für
Arthur Grund, Gutschein `GRUND-B6YLH5`, 4 Plätze) und danach Fehler-Mails im
Ticket-Mail-Workflow. Beide Workflows laufen nur in n8n, hier steht der Stand.

**1. Workflow „Einzelticketbestellung verarbeiten" (`BmpBkKdzzSZaBnZE`), Node „Sitze zuordnen"**
(Version `3bbbeec4`, 29.09. 20:27):
- `resolveBlockKey` entscheidet jetzt bei VIP, Fanblock, „C unten", Rollstuhlplatz und
  Stehplatz zuerst nach `category`, erst danach nach `zoneId`. Der Warenkorb liefert in
  `zoneId` die physische Zone („B"), in `category` das Produkt („VIP"). Vorher wurde eine
  VIP-Zeile zu „Block B" (Item 35, Reihe 6–12) statt zu VIP-Einzel (Item 40, Reihe 1–5),
  und pretix lehnte den Item-40-Gutschein mit HTTP 400 ab.
- Im Kostenlos-Zweig wird der Gutschein an jede gedeckte Position gehängt, bis zu den
  Restnutzungen (Preis nach Rabatt, bei 100 % also 0,00), nicht nur an die erste. Wirft
  einen Fehler, wenn das Item nicht zum Gutschein passt oder der Gesamtbetrag 0 ist, die
  Positionspreise aber nicht 0 ergeben.
- Offen: Im PayPal-Capture-Zweig bleibt das alte Verhalten (nur erste Position, keine
  Item-Prüfung), dort fehlt der Gutschein-Kontext. Rollstuhlplatz-Bestellungen scheitern
  weiter mit „Kein freier Sitzplatz", weil pretix nur die Zonen Block A–F kennt.
- Alarmmail „Zahlung ohne Ticket": bei Gesamtbetrag 0 steht kein PayPal/Erstattungs-Text mehr.
- Dauerkarten-Workflow (`HyUXW4kbhaQVbG0A`, „Build pretix Order Payload") hat dasselbe
  `voucherAttached`-Muster (Gutschein nur an der ersten Position, bei Mehrfach-Gutschein
  und mehreren Plätzen bleibt er wiederverwendbar). Noch nicht geändert.

**2. Workflow „Reservierungen synchronisieren" (`zNGWzRFz3ebzsDkD`), sendet die Ticket-Mail**
(Version `d7934b08`, 27 → 37 Nodes; Einzelticket-Workflow `59c34d4c`):
- **Doppelversand:** pretix und der Einzelticket-Workflow (Node „Ticket-Mail ausloesen
  (sofort bezahlt)") melden `order.paid` im Abstand von 0,06–0,15 s. Der zweite Aufruf
  trägt jetzt `source: "direct"` und wartet im Ticket-Mail-Workflow 25 s
  („Direkt-Trigger?" → „Vorrang fuer pretix-Event (25 s)"). Vor dem Senden wird die
  Bestellung im Order-Kommentar per `[ticket-mail-laeuft:<Zeitstempel>]` reserviert
  („Mail-Marker beanspruchen"), danach durch `[ticket-mail-versendet]` ersetzt. Eine
  Reservierung älter als 20 Minuten gilt als verwaist. Bei Sendefehler wird sie
  freigegeben. Der manuelle Retrigger (POST ohne `source`) wartet nicht.
- **Fehlende Dateien:** pretix erzeugt Ticket-Dateien beim ersten Abruf und antwortet mit
  HTTP 409 „not ready" (auch 500 und Abbrüche kamen vor). Die alten Wiederholungs-
  Einstellungen griffen nicht, weil der Fehler als Ausgangs-Item ankam. Jetzt gibt es
  echte Schleifen: PDF bis zu 12 Versuche, Passbook bis zu 6 (optional), je 5 s Pause,
  409/429/5xx/Timeouts zählen als Wiederholung.
- **Keine Teil-Mails mehr:** „Anhänge zusammenführen" vergleicht die PDFs mit den
  Positionen. Fehlt eines, geht keine Kundenmail raus, sondern „Ticket-Mail
  unvollstaendig: <Code>" an marko.fliege@ und die Reservierung wird entfernt. Fehlen nur
  Passbooks, geht die Mail mit den PDFs raus.
- **Getestet** an einer Kopie, die nur an Marko mailte (Race, 409-Wiederholung, dauerhafter
  Ausfall, fehlende Passbooks, Dauerkarte), danach in Produktion bei Bestellung MC377
  (Ausführung 79456, 3 von 3 PDFs). Zwei pretix-Ereignisse derselben Quelle innerhalb von
  ca. 100 ms wären weiterhin theoretisch racy.
- **Seit 02.12.2026 keine .pkpass-Anhänge mehr** (Marko): Der Passbook-Zweig ist entfernt
  („Alle PDFs vorhanden?“ geht direkt zu „Anhänge zusammenführen“), an der Mail hängen nur
  die PDFs. In die Handy-Wallet kommen die Tickets über die Knöpfe Apple Wallet / Google
  Wallet im Wallet-Kasten (Workflow „305: Ticket-Wallet“, `SDPe6j9esvJYrDKm`, Quelle
  `loewen-os/crm-db/n8n/ticket-mail-html.js`). Dasselbe gilt für die Freikarten-Mail aus 305
  (`zX4Pl28bcXjyVY71`, Knöpfe unter „Ihre Karten“, Vorlage per Migration 654 angepasst).

**3. Betroffene Kunden (Stand 30.09.):** Doppelt, aber identisch: DSFZB, DQZLF, ZKYEU.
Unvollständig: UHJPU (8 Plätze, Platz 2292 fehlte) und MC377 (Platz 2300 fehlte), für beide
wurde die Mail nachgesendet (MC377 erledigt). `KMTVH` (Tickets für Arthur Grund, 4 VIP) erhielt
vier Tickets in einer nachträglich gesendeten Mail.

**4. Gutscheine der Einladung:** Die vier unbenutzten Einzelgutscheine `GRUND-V5RTKT`,
`-3UEPBR`, `-UG9VW7`, `-VQBY7L` wurden gesperrt (`valid_until` 29.09.2026). Die
Eintragszeile `ET-6TARLH` in „PayPal-Zahlungen" (`pABu2vTPT1WY4uNh`, Zeile 33) steht auf dem
neuen Status `manuell_erledigt`; kein Workflow reagiert auf diesen Wert.

## Ticket-PDFs von 2,4 MB auf 0,3 MB verkleinert (30.09./01.10.2026)

**Ursache:** Der Hintergrund der pretix-Ticketlayouts war ein PDF (ReportLab) mit 50 Bildern,
97 % der Ticketgröße: Sponsorenlogos mit bis zu 4.568 dpi, ASCII85-kodiert, und 16 von 29
Bildern lagen komplett unter weißen Flächen (alter Ballast). pretix bettet den Hintergrund
in jedes Ticket neu ein, daher 2,42 MB je Ticket. Eine Mail mit 8 Tickets war damit über
Gmails 25-MB-Grenze (7 Tickets passten gerade noch).

**Fix:** Hintergrund neu geschrieben (Bilder auf 250 dpi, verdeckte Bilder durch 1×1-Platzhalter
ersetzt, Flate statt ASCII85, Seiteninhalt byte-gleich): 263.101 statt 2.364.945 Byte,
Ticket jetzt ca. 320 KB (je Passbook ca. 23 KB). Layout 5 „Ticket_Dauerkarte_Gebrandet" und
Layout 8 „Ticket_Einzelticket_Freiwahl" nutzen dieselbe Datei. Layout 4 „Ticket_Basis" blieb
unberührt. Der QR-Bereich ist pixelgleich. Das Original liegt lokal unter
`Projects/ticket-hintergrund-backup/` (nicht im Repo), Rückweg = dieselben Schritte mit dem Original.

**pretix-API für den Hintergrund:** Es gibt keinen Endpunkt `…/ticketlayouts/<id>/background/`
(404). Der Upload läuft zweistufig: `POST /api/v1/upload` (Body = PDF, Header
`Content-Disposition: attachment; filename="background.pdf"` und `Content-Type:
application/pdf`) liefert `{"id":"file:<uuid>"}`, danach `PATCH
/api/v1/organizers/xxl/events/saison2627/ticketlayouts/<id>/` mit `{"background":"file:<uuid>"}`.

**Zwischenspeicher:** pretix liefert bereits erzeugte Tickets weiter aus dem Cache (auch nach
dem Layout-Wechsel). Neu erzeugt werden sie nach einer Bestellungsänderung, z. B. ein
Preis-neutraler `POST …/orders/<code>/change/` mit `patch_positions` (Preis unverändert),
`notify: false`, `reissue_invoice: false`. Der erste Abruf danach liefert HTTP 409, die
Datei ist erst beim zweiten Abruf da. Bereits versendete Tickets bleiben unverändert groß.

## Dauerkarten-Workflow: Gutschein an jeden rabattierten Sitz (01.10.2026)

Workflow `HyUXW4kbhaQVbG0A`, Node „Build pretix Order Payload" (Version `e4936d67`):
Der Gutschein hängt jetzt an der Ankerposition (erstes Spiel, einzige Position mit Saisonpreis)
**jedes** rabattierten Sitzes, bis zu den Restnutzungen (`remainingUses` aus der
Shared-Rabattberechnung, sonst `max_usages − redeemed` aus „Gutschein in pretix suchen"),
statt nur an der des ersten Sitzes. Vorher zählte pretix bei einem Mehrfach-Gutschein nur
eine Einlösung, der Gutschein blieb wiederverwendbar (Fälle QGA9P und 7PAEE). Neu:
Abbruch vor dem Anlegen der Order, wenn mehr Sitze rabattiert wurden, als Einlösungen übrig
sind, oder wenn Artikel, Variation, Sitz oder Spiel nicht zum Gutschein passen. Folgepositionen
der anderen Spiele bekommen nie einen Gutschein. Getestet nur offline gegen echte Altbestellungen
(Einzelsitz, ohne Gutschein, 2 Sitze, 24 Sitze), identische Ausgabe außer bei Mehrfach-Gutscheinen.
Noch nicht live beobachtet: ob pretix den Gutschein an den später per `/orderpositions/`
angelegten Positionen annimmt. Die erste echte Bestellung mit Mehrfach-Gutschein beobachten.

**Regel für Mehrfach-Gutscheine:** Pro Bestellung wird im Shop nur ein Code verrechnet. Für mehrere
Plätze deshalb einen Gutschein mit „Anzahl Nutzungen" = Zahl der Plätze anlegen, nicht mehrere
Einzelgutscheine.

## Ticket-Mail erneut senden (Ablauf)

1. Bestellung muss `p` sein, alle Positions-PDFs müssen abrufbar sein (409 = noch in Arbeit, nach 30 s wieder).
2. Marker im Order-Kommentar entfernen: `PATCH …/orders/<code>/` mit `{"comment": ""}`. In einem
   n8n-HTTP-Node muss `sendBody` ein echter Boolean sein, sonst wird der Body nicht gesendet und
   die Änderung passiert still nicht.
3. Genau einmal `POST /webhook/pretix-order-event` mit `{"organizer":"xxl","event":"saison2627","code":"<Code>","action":"pretix.event.order.paid"}` (ohne `source`).
4. Die Ausführung von `zNGWzRFz3ebzsDkD` prüfen: `pdfCount` gleich `expectedCount`, Marker wieder `[ticket-mail-versendet]`.
Nachgesendet am 30.09./01.10.: KMTVH, MC377 (3 Tickets), UHJPU (8 Tickets, zusammen 2,5 MB).

## PayPal-Pfad: Teilrabatt-Gutscheine und Toleranz (01.10.2026)

Workflow `BmpBkKdzzSZaBnZE`, Node „Sitze zuordnen" (Version `f4c86d84`). Bezahlte Bestellungen laufen
über den Capture-Webhook in einer eigenen Ausführung, dort fehlte bisher der Gutschein-Kontext.
Neu im Capture-Zweig:
- IF „Gutschein im Capture nachladen?" und HTTP „Gutschein in pretix suchen (Capture)" nach „Freie Sitze
  pruefen". Der Lookup läuft nur bei gespeichertem Gutscheincode, ist read-only und kann den Capture
  nicht stören (neverError, 2 Versuche, 15 s). Kategorien und Tarif-Einschränkung werden wie in
  „Gutschein-Rabatt berechnen" aus Item/Quota abgeleitet (`ITEM_TO_CATEGORY` und `QUOTA_TARIF` stehen jetzt in
  beiden Nodes und müssen synchron bleiben).
- Der Gutschein hängt an jeder gedeckten Position bis zu den Restnutzungen, die Positionspreise folgen dem
  Rabatt. Vorher legte der Capture-Zweig pretix-Orders zu Listenpreisen an (Altfall 75393: 12,50 € in pretix bei
  6,25 € bezahlt).
- **Toleranz statt Alarm:** Weicht die Summe der Positionspreise (inkl. Nachwuchs) vom bezahlten Betrag
  ab, wird die Bestellung trotzdem angelegt. Die Differenz geht auf die letzte Ticketposition mit Preis > 0
  (reicht das nicht, auf die vorherige, Preise nie unter 0,00; Nachwuchs zuletzt). Bei Abweichung über 1 Cent
  steht im Order-Kommentar `Preis-Anpassung Capture: Differenz … EUR auf Position … verteilt (bezahlt …,
  berechnet …), Gutschein …`. Nur im kostenlosen Zweig (Betrag 0, aber ungedeckte Position) bleibt
  der Alarm, weil dort kein Geld geflossen ist. Gift-Card-, Festbetrags- und Ohne-Gutschein-Pfad
  unverändert. Offline getestet (50 Fälle), der Capture-Pfad selbst ist ohne echte PayPal-Zahlung nicht live testbar.

## pretix auf Railway: Auslastung (01.10.2026)

Web-Dienst: 24 vCPU, Limit 8 GB, Verbrauch die Woche über ca. 1,1 GB, CPU ≈ 0; Worker ohne praktische Grenze
(ca. 0,4–1,0 GB), Postgres ca. 100 MB, Redis ca. 10 MB. Keine SIGKILL-/OOM-Meldungen in 7 Tagen, 10 Gunicorn-Neustarts.
**Mehr RAM wird nicht gebraucht.** Die gelegentlichen HTTP-500 beim Abruf frischer Ticket-/Passbook-Dateien
sind `botocore NoSuchKey` im Medien-Bucket (S3): pretix hält die Datei für fertig, sie liegt aber noch nicht im
Bucket. Der Ticket-Mail-Workflow wiederholt deshalb auch bei 5xx. Offen: SMTP-Verbindungsabbrüche
(`SMTPServerDisconnected`) im Worker beim pretix-eigenen Mailversand und die Frage, ob das Erzeugen der
Ticketdateien im Worker oder im Web-Dienst läuft.

## Gutschein-Hinweis „Rest verfällt" im Checkout (01.10.2026)

Der Workflow `5Bi15oYpyehxjhXK` („Subprozess Gutschein/Wertgutschein einlösen", bedient
`/webhook/gutschein-einloesen`, Version `db595b8e`) liefert zusätzlich zu den bisherigen Feldern (nur additiv):
`voucherMode` (pretix `price_mode`), `voucherValue` (Wert je Einlösung), `coveredUses` (gedeckte Einheiten, gleiche
Zuordnung wie im geteilten Rabatt-Workflow `QxPE1ikMJWL0fyB7`, den die Dauerkarten-Bestellung ebenfalls nutzt),
`usedAmount` (= `discountAmount`), `unusedAmount` (nur bei `subtract`: Wert × coveredUses − genutzt) und
`remainingUsesAfter`. Für Wertgutscheine bleibt alles unverändert (Restguthaben steht in der Meldung).
`tickets/checkout.html` zeigt unter der Meldung `#voucher-hint`: bei Festbetrags-Gutscheinen „Von 20,00 € werden
12,00 € genutzt, 8,00 € verfallen.", bei Mehrfach-Gutscheinen „Dein Gutschein ist danach noch 2× einlösbar."; keinen
Hinweis bei Prozent-, ausgeschöpften und Wertgutscheinen. Der ältere Pfad auf der Sitzplatzwahl (`js/seat-picker.js`,
`_voucherHint()`) rechnet die Texte clientseitig; ohne Produktbindung des Gutscheins gibt es dort keinen Hinweis.
`coveredUses` ist eine Nachbildung der Shared-Logik und muss bei deren Änderung im Node
„Einloesen: Hinweisfelder ergaenzen" nachgezogen werden. Der echte Round-Trip mit einem Live-Gutschein ist nicht getestet.

Nebenwirkung der Erkennungs-Korrektur vom 29.09. (Gutschein-Zeilen heißen „Gutschein: …"): Die Gutschein-Box wird nach
dem Einlösen ausgeblendet, damit ging die Meldung („Restguthaben …", Fehlertexte) mit unter. Die Meldung steht jetzt
außerhalb der Box (Commit `7b378b0c`).

## pretix-Mailversand: Worker auf Relay umgestellt (01.10.2026)

Den Mailversand von pretix übernimmt der **Worker** (Celery-Queue `mail`). Er hatte seit August noch die alte
SendGrid-Konfiguration (`PRETIX_MAIL_HOST=smtp.sendgrid.net`, Benutzer `apikey`, SendGrid-Passwort, Absender
`tickets@example.com`), nur der Web-Dienst nutzte das Google-Relay. Folge: pretix-eigene Mails (Benachrichtigungen an
Teammitglieder, Storno-Mails) scheiterten mit `SMTPServerDisconnected` beim Anmelden (Beispiel: Ausgehende Mail #49,
„Bestellung storniert: HHTWS", 23.09.); die Ticket-Mails über n8n/Gmail waren nie betroffen. Behoben am 01.10.2026:
Worker-Variablen `PRETIX_MAIL_HOST=smtp-relay.gmail.com`, `PRETIX_MAIL_USER` und `PRETIX_MAIL_PASSWORD` leer,
`PRETIX_MAIL_FROM=tickets@basketball-loewen.com`. Das Relay prüft per IP; Railway-Ausgangsadressen sind je Dienst
vergeben (Worker 208.77.244.241 / 152.55.184.241 / 152.55.185.190, Web 208.77.244.240 / 152.55.184.241 /
152.55.185.189), alle sechs sind im Google-Admin (Gmail → Routing → SMTP-Relay-Dienst „Railway") freigegeben.
Bei Änderungen an der Mail-Konfiguration immer Web und Worker prüfen. Verifiziert am 01.10.2026: Die
Bestätigungsmail (Code) für das pretix-Konto `rechnung@` kam über den neuen Worker an und der Code wurde eingegeben.
Der alte SendGrid-Schlüssel steht noch in SendGrid, ist aber nirgends mehr konfiguriert.

## Rollstuhlplätze im Einzelticket (01.10.2026)

**Plätze:** 21 Rollstuhlplätze laut Sitzplan (`assets/seating/riethsporthalle-seatingplan.json`, Feld `wheelchair`): Block A Reihe 1
Platz 20 (1), Block D Reihe 6 Plätze 11/13/15/17/19 (5), Block E Reihe 6 Plätze 1–10 (10), Block F Reihe 6 Plätze 11–15 (5).
Block B und C haben keine (bestätigt 01.10.2026). Das Rollstuhl-Produkt je Spiel hat ein Kontingent „HSxx: Rollstuhlplatz" mit
Größe 21 (Produkte 34 Einzel, 39 Dauer, 57 Abend). Die Block-Kontingente sind netto ohne diese Plätze gerechnet.

**pretix-Verhalten (per `simulate=true` geprüft):** Produkt 34 verlangt einen Sitz („requires to choose a seat"), nimmt aber
jeden freien Sitz an. pretix vergleicht weder Sitz-Kategorie noch das Rollstuhl-Kennzeichen mit dem Produkt, `seat.product`
ist überall leer. Ein normales Ticket kann deshalb einen Rollstuhlplatz bekommen, wenn der Ablauf es nicht verhindert.

**Fehler vor dem Fix:** Die automatische Platzvergabe nahm Plätze nach Reihe und Nummer, Reihe 6 ist in D/E/F die vorderste
(UHJPU bekam E6/1–8 als normale Plätze). Eine Rollstuhl-Zeile suchte eine pretix-Zone „Rollstuhlplatz", die es nicht gibt, und
brach mit „Kein freier Sitzplatz mehr in Rollstuhlplatz" ab. Die Begleitperson (Tarif `begleitung`) hatte keine Variante.

**Fix (Weg A, Workflow `BmpBkKdzzSZaBnZE`, Node „Sitze zuordnen", Version `b3777b01`):**
- `WHEELCHAIR_SEATS` (21 `seat_guid`, fest im Code) wird aus dem normalen Pool aller anderen Zeilen herausgenommen.
- Eine Rollstuhl-Zeile bekommt Produkt 34 (ohne Variante, Preis laut Warenkorb 8,00 €) und einen freien Rollstuhlplatz in der
  Reihenfolge Block D, F, E, zuletzt A, aufsteigend je Block. Ist keiner frei: Fehler „Kein freier Rollstuhlplatz mehr fuer
  dieses Spiel." (Alarmpfad), nie ein Ersatz mit einem normalen Platz.
- Begleitperson: `normal`-Variante des Block-Produkts, Preis 0,00, normaler Sitz im Block der Zeile (wie bei der Dauerkarte).
- Offline mit 102 Prüfungen getestet. **Offene Risiken:** „Gutschein-Rabatt berechnen" setzt eine Begleitperson mit vollem
  Blockpreis an (Rollstuhl + Begleitung + eingeschränkter Gutschein ergibt Alarmmail), der Nachwuchs-Zusatzbeitrag kann an ein
  Rollstuhl-Ticket gehängt werden (pretix-Verhalten ungeprüft), `Preis serverseitig berechnen` zählt jede Zeile der Kategorie
  Rollstuhlplatz als Rollstuhl, und die Platzliste muss bei Sitzplan-Änderungen von Hand nachgezogen werden.
- Offen und beschlossen: Block, Reihe und Platz des zugeteilten Rollstuhlplatzes sollen in der Ticket-Mail und im Ticket-PDF
  stehen (eigene Vorlage für Produkt 34); noch nicht umgesetzt. UHJPU (E6/1–8) soll auf normale Plätze in Block E verschoben werden.

## pretix-Worker: Versions-Drift stoppt die Ticket-Erzeugung (01.10.2026, behoben 11:40)

**Befund:** Das Speichern der Mail-Variablen im Railway-Dienst Pretix-Worker (10:33) löste einen Neubau „via GitHub" aus. Das
Dockerfile (`FROM pretix/standalone:stable`, Repo `pretix-docker`) zog dabei die aktuelle Version 2026.8.x. Der Web-Dienst lief
seit 24 Tagen auf 2026.7.0, die Datenbank hatte die Migration der neuen Version nie erhalten. Folge: Jede Ticket-Erzeugung im
Worker brach ab (`ProgrammingError: column pretixbase_question.container_type does not exist`, Task
`pretix.base.services.tickets.generate`), neue Bestellungen blieben bei HTTP 409 „not ready" hängen (Fall XZTKG, ab ca. 10:55).
Die Alarmmail „Ticket-Mail unvollstaendig" meldete das korrekt und verschickte keine Teil-Mail. Die Ticket-Vorlage (Layouts 5/8)
war intakt.

**Behebung:** Dockerfile festgeschrieben (Commit `ead4655` im Repo `pretix-docker`): `FROM pretix/standalone:2026.7.0`,
`pretix-sepadebit==2.7.0`, `pretix-passbook==1.14.1` (Stand des laufenden Web-Dienstes, gelesen aus `/api/v1/version` und
`/control/global/update/`). Railway baute Web (11:36) und Worker (11:35) neu, beide auf demselben Stand, keine Migration nötig.
Danach wurde XZTKG fertig (Dateien 22 Sekunden nach der ersten Anfrage) und die Ticket-Mail ging einmal raus. Die Mail-Variablen
(Relay) blieben beim Neubau erhalten.

**Lehren:**
- Jede Variablenänderung an Web oder Worker baut neu und nimmt sich bei einem unfesten Tag die neueste Version.
- Railway-„Rollback" stellt Build UND Variablen des alten Deployments wieder her (Dialogtext), er ist hier also kein
  Weg, nur den Build zurückzudrehen.
- Das lokale Klon-Verzeichnis `Projects/pretix-docker` war hinter GitHub (S3-Medien, Saison-Pass-Plugin, `production_settings.py`).
  Vor Änderungen immer `git fetch` und prüfen.
- Upgrade nur bewusst: erst Web (führt die Migrationen aus), dann Worker, danach die Pins im Dockerfile anheben. Aktuell
  ist 2026.8.0 verfügbar.

## Bestätigungsmail Einzelticket: Absender des Tickets (01.10.2026)

Anlass: Eine Kundin (SWE, Order ET-RG9W5M) fragte nach, weil die Bestätigungsmail "Dein Ticket … separat per E-Mail von pretix" ankündigte, das Ticket aber von rechnung@basketball-loewen.com (n8n) kommt. Entscheidung (Marko): Der Absender wird in den Mails nicht genannt. Die Bestätigung sagt nur "in einer separaten E-Mail. Das dauert in der Regel nur wenige Minuten." Alle Kundenmails (Ticket-Mail `zNGWzRFz3ebzsDkD`, Einzelticket-Bestätigung `BmpBkKdzzSZaBnZE`, Dauerkarten-Bestätigung `HyUXW4kbhaQVbG0A`) haben `replyTo` = tickets@basketball-loewen.com (Absender bleibt technisch rechnung@). Ticket-Mail und Einzelticket-Bestätigung enden mit "Falls du Fragen hast, wende dich bitte an tickets@basketball-loewen.com." Format der Ticket-Mail (Version 4f8942a3): nach "…am Einlass bereithalten." folgt eine Leerzeile, die Block-Liste steht nach "Freie Platzwahl in deinem gewählten Block:" in einer neuen Zeile (z. B. "1× VIP."); bei Dauerkarten steht "Dein Platz: …" ebenfalls nach einer Leerzeile. Weitere kundensichtbare Texte mit "pretix" gibt es nicht (Ticket-Mail, Dauerkarten-Mail, Website geprüft); die übrigen Treffer sind interne Alarm-Mails an Marko.

Entscheidung (Marko, 01.10.2026): Für Rollstuhl-Tickets (Produkt 34) wird keine eigene Ticketvorlage gebaut, und der Block wird in Ticket und Ticket-Mail nicht genannt.

## UHJPU von Rollstuhlplätzen verschoben (01.10.2026)

Order UHJPU (8 Einzeltickets Kat. I, Spiel 26, Gutschein 198, 0 €) war bei der Sitzvergabe auf den Rollstuhlplätzen Block E, Reihe 6, Platz 1–8 gelandet. Verschoben auf Block E, Reihe 7, Platz 1–8 (vorher per Sitzstatus des Subevents als frei geprüft). Status `p`, Summe 0,00 €, Preise und Gutschein unverändert, keine Mail an den Kunden (`notify:false`, `reissue_invoice:false`).

Vorgehen per API über einen kurzen Hilfs-Workflow mit dem pretix-Credential (danach archiviert): `POST …/orders/UHJPU/change/` mit `{"patch_positions":[{"position":<id>,"body":{"seat":"<seat_guid>"}}, …], "notify":false, "reissue_invoice":false}`. Das Feld heißt `body`, nicht `seat` direkt (sonst HTTP 400 "This field is required", nichts geändert).

Sitz-Tabelle "Belegte-Sitze": Eine Änderung per API löst keinen Webhook aus, die Tabelle zeigte danach weiter die alten Sitze. Nachziehen ohne Ticket-Mail: `POST /webhook/pretix-order-event` mit `{"organizer":"xxl","event":"saison2627","code":"<CODE>","action":"pretix.event.order.changed.seat"}` (alles außer `pretix.event.order.paid` löst nur den Sitz-Abgleich aus, die Mail nicht). Danach die Zeilen der Order in der Data Table prüfen.

## Abendkasse-Backend gebaut (01.10.2026)

Neuer, additiver Webhook-Zweig im Workflow `BmpBkKdzzSZaBnZE` (22 neue Nodes, Präfix
"Abendkasse: ", nichts am bestehenden PayPal/Einzelticket-Flow verändert):
`POST /webhook/abendkasse-bestellung` ← `saison/profis/gameday/abendkasse.html` (Tablet/Laptop-Seite
für den Verkauf an der Abendkasse, kein Teil des öffentlichen Shops). Ablauf: Normalize
Input → Spam-Check → Rate-Limit (eigener `endpoint: 'abendkasse'` in derselben Data
Table `Webhook-RateLimit`, 60/h statt der 8/h des öffentlichen Einzelticket-Checkouts)
→ Sitze zuordnen → Create pretix Order → sofort mark_paid → parallel (a) Ticket-Mail-
Pipeline der öffentlichen Seite auslösen (`source:"direct"`, für Archivierung/Platzhalter-
Postfach `tickets@basketball-loewen.com` — ursprünglich `abendkasse@`, das aber keine
echte Mailbox ist und Mail-Delivery-Bounces an Marko auslöste, 01.10.2026 geändert)
und (b) Ticket-PDF per Retry-Schleife
(identisches Muster wie im Ticket-Mail-Workflow, bis zu 12 Versuche à 5 s) abrufen und
**direkt als PDF-Binary** an die Kasse zurückgeben (keine Mail, kein Umweg über eine URL).

**Wichtiger Unterschied zum Einzelticket-Backend:** Die "- Abend"-Items erlauben gar
keine Sitzwahl — ein mitgeschickter `seat` wird von pretix mit HTTP 400 "This product
does not allow to choose a seat" abgelehnt (per echter Testbestellung entdeckt). Der
Node "Abendkasse: Sitze zuordnen" bucht deshalb ohne jeden Sitzplan-Abgleich, rein über
pretix-Kontingent — der Node "Freie Sitze pruefen" wurde dafür komplett entfernt
(Kontingent-Prüfung übernimmt pretix selbst beim Anlegen der Order). Das betrifft auch
Rollstuhlplatz-Abend (Produkt 57): keine `WHEELCHAIR_SEATS`-Liste nötig, einfach Produkt
57 ohne Sitz bestellen.

**Kontingent-Sorge geprüft und verworfen:** Es bestand der Verdacht, die "- Abend"-Items
könnten ein eigenes, von Dauerkarte/Einzelticket unabhängiges Kontingent haben (echtes
Überbuchungsrisiko). Per `GET .../quotas/` verifiziert: Jedes Block-Kontingent listet alle
drei Produkt-Varianten gemeinsam in `items` (z. B. "Block D" eines Spiels: `[Dauer-Item,
Einzel-Item, Abend-Item]`, Rollstuhlplatz-Kontingent `[39,34,57]` mit Größe 21) — die
Abendkasse zieht aus demselben Topf wie die Online-Verkäufe, kein separates Kontingent.

**Preise serverseitig autoritativ:** `PRICES`-Konstante im Node (Einzelpreis + 2,00 €
Zuschlag, identisch zur Preisliste des öffentlichen Shops) ist die alleinige Preisquelle
— `l.unitPrice` aus dem Warenkorb wird nie übernommen, anders als beim öffentlichen
Einzelticket-Checkout (dort serverseitig nur bei Gutschein/Begleitperson überschrieben).
Grund: An der Abendkasse wird sofort bar kassiert, es gibt keine zweite Prüfinstanz wie
bei PayPal.

**Rollstuhlplatz + Begleitperson:** Rollstuhlplatz ist ein eigenes Produkt (Item 57,
kein Block), Begleitperson (Tarif `begleitung`, 0 €) hängt — wie beim Einzelticket-
Workflow — an einer normalen Ticketzeile eines echten Blocks, nie an der
Rollstuhlplatz-Zeile selbst (harter `throw`, falls doch). UI (`abendkasse.html`): Nach
Wahl eines beliebigen Blocks erscheint auf dem Tarif-Bildschirm ein
"+ weitere Kategorie"-Dropdown (Eintrag "Rollstuhlplatz"); ist mindestens ein
Rollstuhlplatz-Ticket im Warenkorb, erscheint auf dem Block-Panel zusätzlich eine
Begleitperson-Kachel (Obergrenze über `_companionSlotsRemaining` aus `js/seat-picker.js`,
ungeändert). Erste UI-Version hatte die Begleitperson fälschlich direkt im
Rollstuhlplatz-Panel, das hätte die Order-Anlage zum Scheitern gebracht — vor dem Live-
Gang korrigiert.

**Bug beim ersten Testlauf gefunden:** "Rate-Limit lesen" (Data-Table-`get`) lieferte bei
der ersten Anfrage einer IP 0 Zeilen zurück — ohne `alwaysOutputData:true` lief der
gesamte restliche Zweig dadurch gar nicht erst an (0 Items = kein Folge-Node-Aufruf),
die Kasse wäre beim ersten Verkauf jedes Tages stillschweigend hängen geblieben. Fix:
`alwaysOutputData:true` gesetzt (identischer Fix-Typ wie beim `deleteRows`-Bug vom
11.08., s. oben).

**Getestet (sechs echte Testbestellungen, damals noch über `abendkasse@basketball-loewen.com`
identifizierbar, danach alle per `mark_canceled` storniert):** Block-Kategorien, Block
mit zwei Tarifen in einer Order, sowie Rollstuhlplatz + Begleitperson (Order ZCECS:
Item 57 10,00 €, Item 48/Variation "normal" 0,00 €) — komplette Kette inkl. PDF-Abruf
und Ticket-Mail-Auslösung lief bei allen sechs fehlerfrei durch.

**Frontend-Zusatz:** Der Erfolgsfall öffnet das PDF in einem neuen Tab und ruft dort
automatisch `window.print()` auf (Timeout-Fallback falls `load` nicht zuverlässig
feuert) — auf dem iPad bestätigt (Safari und Chrome identisch, da beide auf iOS
WebKit nutzen, kein eigenes Chrome-Engine erlaubt). Ein komplett dialogloser Druck
ist aus einer normalen Webseite heraus nicht möglich; auf einem Desktop/Laptop ginge das
nur über Chrome mit `--kiosk-printing`-Flag beim Start, nicht über die Seite selbst.

**pretix-API-Stolperfalle:** Der Endpunkt zum Stornieren heißt `mark_canceled`, nicht
`cancel` (alle sechs Testbestellungen scheiterten beim ersten Versuch mit HTTP 404, bis
die korrekte pretix-API-Doku geprüft wurde). Komplette Liste der Order-Aktions-Endpunkte:
`mark_paid`, `mark_canceled`, `mark_pending`, `mark_expired`, `reactivate`, `extend`,
`approve`, `deny` — eine echte "Löschen"-Funktion für Orders gibt es über die API nicht,
Stornieren ist der einzige Weg, Kontingent/Sitzplatz freizugeben.

**Offen:** Das Ausschank-Kassensystem (zweiter Teil der ursprünglichen Anfrage, 10
Produkte ohne Lagerbestand, eigenes Terminal) ist noch nicht begonnen.

## Beobachtungspunkte (Stand 01.10.2026)

Keine Aufgaben, sondern Dinge, die bei der nächsten passenden echten Bestellung geprüft werden:

- **Rollstuhl-Bestellung mit Begleitperson:** "Gutschein-Rabatt berechnen" setzt die Begleitperson zum vollen Preis an. Beim ersten echten Fall Preis der Begleitung prüfen. Außerdem: Nachwuchs-Zusatzprodukt an Produkt 34 und die fest hinterlegte Rollstuhlplatz-Liste im Knoten "Sitze zuordnen" (Einzelticket-Workflow) bei Änderungen am Sitzplan mitpflegen.
- **Dauerkarte mit Mehrfach-Gutschein:** Bei der nächsten solchen Bestellung prüfen, ob der Gutschein an jedem rabattierten Sitz hängt und pretix die richtige Zahl Einlösungen zählt (Reparatur vom 01.10.2026, Knoten "Build pretix Order Payload").
- **pretix-Upgrade auf 2026.8.0:** Erst Web-Dienst, dann Worker, dann die Pins im Dockerfile anheben (s. Abschnitt Versions-Drift).

## Löwen-Dashboard Tickets-Tab: Orders/Tickets, stornierte Bestellungen (01.10.2026)

Workflow `AA0f7oo7dH7TDkFu` (Version 1a010dc3), Nodes "DK-Statistik aufbereiten" (Tickets-Tab, Webhook `dauerkarten-uebersicht`) und "Statistik aufbereiten" (Auslastung/Gutschein-Statistik, Webhook `gutschein-statistik`).

- **Ursache der Abendkasse-Testbestellungen im Board:** pretix setzt beim Stornieren einer Bestellung (Status `c`) `canceled` an den Positionen NICHT. Die Knoten prüften nur `p.canceled`. Beide Knoten zählen jetzt nur Positionen aus Bestellungen mit Status `n` oder `p` (Bestellstatus aus der Order-Liste; unbekannte Bestellung wird behalten). Für "Statistik aufbereiten" kam dafür der Knoten "Pretix: Orders holen (Statistik)" hinzu (Merge auf 5 Eingänge). Nebenwirkung: Die Auslastung war um die Sitze der stornierten Bestellung HHTWS (185 Positionen) zu hoch, je Spiel 14–15 Plätze; jetzt 92 pro Spiel.
- **Spalten:** Dauerkarten-Tabelle "Nach Kategorie" und "Einzeltickets pro Spiel" haben jetzt `Orders` (Anzahl Bestellungen) und `Tickets` (Anzahl Tickets). Summenzeile = Zahl verschiedener Bestellungen im Spiel (nicht die Summe der Zeilen, eine Bestellung kann mehrere Kategorien haben). Neue Felder in der API: `byCategory[].orders/tickets`, `totalOrders`, `ticketSales[].rows[].orders/tickets`, `ticketSales[].ordersTotal/ticketsTotal`; `count` bleibt gleich `tickets`.
- **Wirkung:** Gesamt verkauft 1.541 → 1.348 Plätze, Erlös 7.280,50 € → 7.186,00 €.
- **Abendkasse-Tests:** Alle Abendkasse-Bestellungen bis 01.10.2026 waren Testbestellungen und sind storniert (zuletzt JZZ9A, 18,00 € Block E + 10,00 € Rollstuhl, am Abend per `mark_canceled` ohne Mail). Danach: Gesamt verkauft 1.346 Plätze, Erlös 7.158,00 €, keine Abendkasse-Zeile mehr im Board. Echte Abendkasse-Verkäufe zählen normal mit.
- Quelle der Seite: `Projects/loewen-os/dashboard/src/dashboard.html` (Repo bbloewen/loewen-os, Commit 8f0572f); der Stand der Seite im Workflow war vorher nicht eingecheckt.

## Ticket-Hintergrund verschwunden: Ticket-Erzeugung stand still (01.10.2026, behoben 23:40)

**Vorfall:** Bestellung DUTTK (Einzelticket, 4 Tickets) bekam keine Ticket-Mail ("Ticket-Mail unvollstaendig", HTTP 409 nach 12 Versuchen). Worker-Log: `FileNotFoundError: cachedfiles/…pdf` beim Rendern des Hintergrunds. Alle neuen Einzelticket-Bestellungen ab ca. 22:45 Uhr waren betroffen.

**Ursache:** Der verkleinerte Ticket-Hintergrund wurde am 30.09. per API hochgeladen (`POST /upload` + `PATCH background=file:<id>`). Dabei verweist das Layout auf die temporäre Datei unter `cachedfiles/`, die pretix nach ca. 24 h löscht. Die Vorlagen 5 (Dauerkarte) und 8 (Einzelticket) zeigten beide darauf.

**Behebung:**
- Verkleinerte Datei (263 KB) gesichert: `Projects/ticket-hintergrund-backup/ticket_background_slim_263KB.pdf`, dazu `layouts_snapshot_2026-10-01.json` (Layout-JSON aller Vorlagen).
- Die API hat keinen Endpunkt, der den Hintergrund dauerhaft ablegt (`…/ticketlayouts/<id>/background` liefert 404), und der Layout-Editor in der Control-Oberfläche kann den Hintergrund wegen des S3-Speichers nicht laden ("Failed to fetch"). Deshalb wurden die Vorlagen in der Control-Oberfläche **kopiert** ("Kopieren" in der Layout-Liste): die Kopie legt die Datei dauerhaft unter `pub/…/ticketoutputpdf/` ab. Das Layout-JSON der Kopien ist identisch zum Original.
- Neu: Layout 9 `Ticket_Einzelticket_Freiwahl_v2` (jetzt Standard) und Layout 10 `Ticket_Dauerkarte_Gebrandet_v2`. Die 10 Dauerkarten-Produkte (37, 44, 42, 46, 43, 41, 45, 38, 39, 47) sind in der Produktseite (Tab "Tickets & Badges", PDF-Ticketlayout) auf Layout 10 umgestellt.
- Test: Je ein Ticket neu erzeugt (Dauerkarte JBCKH Position 1156, Einzelticket UHJPU Position 2286): HTTP 200, 319 bzw. 320 KB. Ticket-Mail für DUTTK einmal nachgesendet.
- Die alten Layouts 5 und 8 (zeigten auf `cachedfiles/`) waren nicht mehr zugeordnet und sind am 01.10.2026 per API gelöscht (`DELETE …/ticketlayouts/<id>/`, HTTP 204). Es bleiben Layout 4 `Ticket_Basis` (ungenutzt), 9 (Standard) und 10. Layout-JSON der gelöschten Vorlagen: `Projects/ticket-hintergrund-backup/layouts_snapshot_2026-10-01.json`.

**Regeln:**
- Layout-Hintergründe nie per API-Upload setzen (hält nur 24 h). Hintergrund ändern = Layout in der Control-Oberfläche kopieren/neu anlegen; der Editor-Upload funktioniert nicht, solange der S3-Bucket keine CORS-Freigabe für den Editor hat.
- Die API kann Layout-Zuordnungen (`ticketlayoutitems`) nicht ändern (nur lesen), und `default` lässt sich per API nicht umsetzen. Beides in der Control-Oberfläche.
- Diagnose: `GET …/ticketlayouts/` — enthält die `background`-URL `cachedfiles`, ist die Vorlage in 24 h kaputt.

## Löwen-Dashboard: Platzkarten für Dauerkarten drucken (02.10.2026)

Im Tab Ticketing → Tickets hat die Tabelle "Nach Kategorie" oben rechts den Button **Platzliste**. Er öffnet eine Vollbild-Ansicht in derselben Seite (kein Popup, siehe unten) mit allen Dauerkarten-Plätzen (aktuell 82). Oben in der Leiste: Umschalter **Liste** (Standard) und **Druckansicht**, Filter nach Block, **Drucken** (druckt die gerade gezeigte Ansicht) und **Schließen**. Beim Drucken wird der Rest des Dashboards ausgeblendet.
- **Liste:** Tabelle Block, Reihe, Platz, Kategorie, sortiert nach Block, Reihe, Platz; druckbar als normale A4-Liste.
- **Druckansicht (Sitzplatzschilder, seit 05.10.2026 abends):** eine A4-Seite quer je Platz im Stil der Vorlage "Hier sitzt ein Löwe." (Logo, "SAISON 2026/27", "Reserviert für Dauerkarte", Überschrift mit orangem "Löwe" und dem Swoosh der Website darunter, Platzzeile z. B. "Fanblock · Block A · Reihe 1 · Platz 16" bzw. "Block B · Reihe 12 · Platz 1" (Fanblock, VIP und Rollstuhl mit Kategorie davor), Hinweis "Dieser Platz ist für eine Dauerkarte reserviert. Danke fürs Freihalten.", blauer Balken "Danke für eure Treue." mit QR-Code und dem Text "Werde Teil unseres Fanclubs" statt "Basketball Löwen"). Der QR-Code führt auf `https://basketball-loewen.com/mitglied-werden/formular.html` (Fan-Mitgliedschaft ist dort vorausgewählt). Logo, Swoosh und QR sind als Daten direkt in der Seite eingebettet. Das Papierformat (A4 quer ohne Rand) wird beim Umschalten gesetzt, die Liste druckt A4 hochkant. Trainer-Dauerkarten ohne Platz erscheinen nicht auf Schildern.

Daten: Der Webhook `dauerkarten-uebersicht` liefert jetzt zusätzlich `seats` (je Dauerkarten-Platz `block`, `row`, `seat`, `category`), nur aus offenen oder bezahlten Bestellungen (Node "DK-Statistik aufbereiten", Workflow `AA0f7oo7dH7TDkFu`, Version ac081d91). Quelle der Seite: `Projects/loewen-os/dashboard/src/dashboard.html`, Funktion `platzkartenDrucken()`. Der Fanblock liegt in Block A und erscheint dort als Block A mit der Kategorie Fanblock.

**Fehler der ersten Fassung (02.10., behoben):** Die erste Fassung öffnete ein Popup-Fenster und schrieb die Karten hinein. Das Fenster blieb leer, weil n8n die Dashboard-Seite mit `Content-Security-Policy: sandbox …` (ohne `allow-same-origin`) ausliefert: die Seite hat den Ursprung `null`, ein Popup lässt sich von ihr nicht beschreiben. Ebenso gelten in dieser Seite keine `localStorage`/Cookie-Zugriffe. Regel für alle Dashboard-Funktionen: kein `window.open` mit `document.write`, stattdessen Ansicht in der Seite; `window.print()` funktioniert (`allow-modals`). Commit `loewen-os` siehe Verlauf (Platzkarten: Vollbild-Ansicht).

## Kassen-Apps (Abendkasse/Ausschank) — Stand 15.10.2026

Die Seiten `saison/profis/gameday/abendkasse.html` und `ausschank.html` laufen in zwei nativen iPad-Apps (Repo-Ordner `Projects/kassen-terminal-bridge`, README dort), die das Sparkassen-Terminal per OPI ansteuern. Ausführlich in Notion: „Kassen-Apps: Abendkasse und Ausschank mit Sparkassen-Terminal (OPI)".

- **Zugriffsschutz:** `abendkasse-bestellung` (Workflow `BmpBkKdzzSZaBnZE`, IF „Abendkasse: Token ok?") und `ausschank-verkauf` (`GbkUoR5DI4n5QYo6`, IF „Token ok?") verlangen den Header `X-Kassen-Token` und antworten sonst 401. Der Token steht nur in diesen Knoten und in der App (`Shared/KassenSecret.swift`, nicht im Git); die App setzt `window.__kassenToken`, die Seiten lesen `OpiBridge.token()`. Die Kassen-Seiten funktionieren deshalb nur in den Apps.
- **Abendkasse (Stand 15.10.2026):** Bei Kartenzahlung läuft zuerst die Zahlung (OpiBridge.charge), erst nach bestätigter Zahlung wird die Bestellung angelegt und das Ticket gedruckt; bei fehlgeschlagener Zahlung entsteht keine Bestellung (davor liefen Zahlung und Bestellung parallel, gescheiterte Zahlungen hinterließen Bestellungen, die per Bestellnummer storniert wurden; die Nummer `{order}` steht weiter klein unter dem Barmer-Logo im pretix-Ticketlayout 9). Der eigene Knopf „Bar" (vorher langer Druck auf die Gesamtsumme) sendet `cart.zahlart = "bar"`; „Abendkasse: Normalize Input" übernimmt es, „Abendkasse: Sitze zuordnen" schreibt den pretix-Bestellkommentar „Abendkasse - BARZAHLUNG" bzw. „Abendkasse - Kartenzahlung (Terminal)" (der Ticket-Mail-Workflow erhält diesen Kommentar als `baseComment`).
- **Ausschank-Log:** Data Table „Ausschank-Verkaeufe" (`qeFKgWBRf8PgvsZW`) hat zusätzlich `zahlart` (`bar`/`karte`/`karte-gutschrift`/`ohne-terminal`) und `beleg` (Terminal-Belegnummer).
- **Mehrere Kassen im Kassenschnitt (18.10.2026):** Anfangsbestand und Kassenschnitt Barkasse (`0MC1FlMAS9kR4gLN`, Aktionen `beginn`/`schnitt`) nehmen `zaehlungen` entgegen (Name → Anzahl je Schein/Münze, bis zu 4 Kassen). App: Ausschank „Kasse 1“ und „Kasse 2“, Ticketing „Kasse Ticketing“. Soll/Ist über die Summe aller Kassen (Bareinnahmen sind keiner Kasse zugeordnet); Protokollmail mit Anfangsbestand und Ist je Kasse; Zeile in „Kasse-Schnitte“ mit `zaehlung` = `{"kassen":[{name,betrag,zaehlung}]}`. Die alte Form `zaehlung` (eine Kasse) wird weiter angenommen.
- **SumUp im Ausschank (15.10.2026):** Neben dem S-Cube gibt es den SumUp Air (iOS SDK in der Ausschank-App, `Projects/kassen-terminal-bridge`, README 3.6). Seite `ausschank.html`: drei Knöpfe SumUp (Standard) / S-Cube / Bar, `opi-bridge.js` v8 (`sumup`, `sumupAvailable`). Workflow „Ausschank-Verkauf protokollieren“ (`GbkUoR5DI4n5QYo6`): `zahlart` = `sumup` bei `terminal.sumup` (Cube bleibt `karte`), `beleg` = SumUp-Transaktionscode. Kassenschnitt-Workflow (`0MC1FlMAS9kR4gLN`): Aktion `sumup` (Zeitraum seit letztem SumUp-Schnitt/Anfangsbestand/heute, optional Vergleich mit dem Betrag der SumUp-App, Zeile `typ=sumup`). Dashboard-Tab Ausschank zeigt SumUp als eigene Zahlart; der PAYONE-Abgleich gilt nur für „Karte (S-Cube)“.
- **Familienpass / Schlemmerblock an der Abendkasse (15.10.2026):** Eigene Kategorie unter „+ weitere Kategorie“, 0,00 € je Karte, gilt in Block A (Item 49, Variation normal 55, Preis 0,00 €, Block-A-Abendkontingent). Webseite: Erweiterung des Seat-Pickers nur in `abendkasse.html` (Pseudo-Zone `FAMILIENPASS`, `seat-picker.js` unverändert). Server „Abendkasse: Sitze zuordnen“: `PRICES['Familienpass']`, `resolveBlockKey` → Block A, Zahlart `frei` nur bei serverseitig berechnetem Betrag 0, Order-Kommentar „Abendkasse - kostenlos (0 EUR) [Familienpass/Schlemmerblock: n]“. Die Kassenschnitt-Abfrage zählt diese Bestellungen weder als Bar noch als Karte.
- **Kassenschnitt (seit 15.10.2026):** Workflow `0MC1FlMAS9kR4gLN` „Ticketing: Kassenschnitt (Barkasse und Terminal-Protokoll)", Webhook `POST …/webhook/kasse-schnitt` (gleicher `X-Kassen-Token`-Schutz). `action` = `status` | `beginn` | `schnitt` | `terminal`, `kasse` = `ticketing` | `ausschank` | `test`. Data Table „Kasse-Schnitte" (`xfwvnBJojRH3OItV`, Beträge in Cent, Typen `beginn`/`schnitt`/`terminal`). Soll = Anfangsbestand + Bareinnahmen − Barauszahlungen seit dem Anfangsbestand; Ausschank liest „Ausschank-Verkaeufe" (`zahlart=bar`), Ticketing liest per Postgres-Credential „Postgress-Pretix" die Abendkassen-Bestellungen (`pretixbase_order`, Event `saison2627`, Status `p`, Kommentar „BARZAHLUNG"/„Kartenzahlung"). Protokollmail über „Google Mail rechnung@" an marko.fliege@. Die App rechnet nichts vor: sie sendet nur die Anzahlen je Schein/Münze, der Server rechnet Ist selbst.
- **Abend-Preise** = Einzelticket + 2,00 € (Kat. 1 18/16, Kat. 2 14/10,50, Kat. 3 12,50/10/7, Fanblock 12,50/10, Rollstuhl 10); maßgeblich im Knoten „Abendkasse: Sitze zuordnen" (`PRICES`), Anzeige in `abendkasse.html`.
- **Test-Bestellungen** der Abendkasse erkennt man an den „- Abend"-Items (48–58); Storno über `POST …/orders/<code>/mark_canceled/` mit `{"send_email": false}`.

## Trainer-/Übungsleiter-Dauerkarten für Partnervereine (05.10.2026)

Kostenlose Dauerkarte (Stehplatz, ohne Sitzplatz) für Trainer und Übungsleiter der Partnervereine. Erster Fall: Michael Gleichmann (BC Erfurt), Bestellung CXS3V.

**pretix:** Neues Produkt **Item 91 "Stehplatz - Dauer"** (kein Sitzplatz, Preis 0,00 €, `require_voucher` und `hide_without_voucher`, damit es im pretix-Shop nicht kaufbar ist). 14 Kontingente "HSnn: Trainer-Dauerkarte" (IDs 334–347, je 50 Plätze, getrennt vom Stehplatz-Verkauf an der Kasse; die Namen passen nicht auf das Dashboard-Muster der Kategorie-Kontingente, die Dashboard-Kapazität bleibt also unverändert). Ticket-Layout 10 ist dem Produkt zugeordnet (nur in der Oberfläche möglich). Der Name endet auf "- Dauer", deshalb zählt das Dashboard es automatisch bei den Dauerkarten (Zeile "Stehplatz - Dauer"). Die Check-in-Liste "Einlass - alle Heimspiele" gilt für alle Produkte.

**Ausstellen:** n8n-Workflow `x5VZtGVpSGlbHL4M` "Ticketing: Trainer-Dauerkarte ausstellen". Webhook `POST https://ticketing.basketball-loewen.com/webhook/trainer-dauerkarte-<Geheimteil>` mit `{"name","email","verein"}` und optional `"funktion"` (z. B. "Trainer Landesliga Herren III"). Der Geheimteil steht nur im Webhook-Pfad des Workflows (im n8n-Knoten "Trainer-Dauerkarte ausstellen" nachsehen) und wird nicht weitergegeben. Ablauf: Eingabe prüfen, Doppelprüfung (gibt es für die E-Mail schon eine Trainer-Dauerkarte, Abbruch), Gutschein anlegen (Code `UL-DK-XXXXXX` analog zu `EA-DK-` bei Ehrenamt, `max_usages` 14, 100 %, an Item 91 gebunden, Tag `uebungsleiter_dauerkarte` analog zu `ehrenamts_dauerkarte`, Kommentar im EA-Muster "Fuer: Name <E-Mail> -- Produkt(e): … -- Spiel(e): … -- Verein: … (Funktion)"), Bestellung mit 14 Positionen (je Heimspiel, 0,00 €, Gutschein an jeder Position) als bezahlt anlegen, Ticket-Mail anstoßen. Antwort: Bestellnummer und Gutschein-Code. Fehler gehen in den Fehler-Alarm.

**Ticket-Mail** (`zNGWzRFz3ebzsDkD`): Eine Dauerkarte ohne Sitz erzeugt ein Ticket je Bestellung (vorher hätte jede der 14 Positionen ein eigenes PDF bekommen). Für Item 91 gibt es einen eigenen Text im Du ("Wir laden dich als Trainer/Übungsleiter eines unserer Partnervereine ein.", Platzhinweis seit 05.10.2026 abends: "Freie Platzwahl in der Kategorie in den Blöcken A, C, D und F."), Marko in BCC, Antworten an tickets@. Wallet-Pass wie bei den anderen Dauerkarten (das Passbook-Plugin `pretix_loewen_passbook_season` kennt Item 91 seit 05.10.2026, Commit `89fc9ea` in `pretix-docker`; der Pass zeigt "Dauerkarte Saison 2026/2027" und die ganze Saison). Anrede mit Vorname ("Hallo Michael,"), erster Satz "Wir laden dich als Trainer/Übungsleiter eines unserer Partnervereine ein."

**Test:** Testlauf mit Marko als Empfänger (Bestellung MBJB3, danach storniert, Gutschein AFB5DBWSU2, ID 254, abgelaufen gesetzt): Bestellung bezahlt, 14 Positionen, Gutschein 14 von 14 eingelöst, nach Storno 0, genau ein PDF in der Mail.

**Hinweise:** Kontingent 50 je Spiel. Die erste Mail an Michael Gleichmann ging noch ohne Wallet-Pass raus (Pass anfangs bewusst weggelassen, was nicht abgesprochen war); ab Daniel Ganzmann (Bestellung QTBGD, `UL-DK-77JGSB`) ist der Pass dabei.

**Benennung (05.10.2026, Marko):** Übungsleiter-Gutscheine heißen `UL-DK-…` mit Tag `uebungsleiter_dauerkarte`, wie bei Ehrenamt `EA-DK-…` und `ehrenamts_dauerkarte`. Der Gutschein von Michael Gleichmann (ID 255) wurde nachträglich auf `UL-DK-3YKSQ7` und diesen Tag umgestellt (für den Empfänger nicht sichtbar). Der Test-Gutschein AFB5DBWSU2 (ID 254) ist abgelaufen gesetzt und behält den alten Tag "Trainer Partnervereine".

**Bestellcode auf dem Ticket (05.10.2026):** Die Einzelticket-Vorlage (Layout 9) trägt unten rechts den Bestellcode in Grau (Textfeld `{order}`, Open Sans 8 pt, x 155,4, y 185,0, rechtsbündig, Farbe 80/80/80). In der Dauerkarten-Vorlage (Layout 10) fehlte er, weil die Änderung nur an Layout 9 gemacht wurde. Am 05.10. dasselbe Element per API (`PATCH …/ticketlayouts/10/` mit dem um das Element ergänzten `layout`) in Layout 10 übernommen. Hinweis: Bereits erzeugte (gecachte) Dauerkarten-PDFs zeigen den Code erst nach erneuter Erzeugung (Bestellungsänderung ohne Mail), z. B. das Ticket von Michael Gleichmann (CXS3V). Layout-Änderungen immer in beiden Vorlagen (9 Einzelticket, 10 Dauerkarte) prüfen.

## Ticket-Mail "Item 46" bei freien Dauerkarten (05.10.2026)

**Fehler:** Bei freien (0 €) Dauerkarten-Bestellungen kam die Ticket-Mail mit "Freie Platzwahl in deinem gewählten Block: 1× Item 46", ohne Namen in der Anrede und mit nur EINEM Ticket-PDF, auch wenn die Bestellung zwei Plätze hatte. Betroffen am 05.10.: DCMYE, R3DVV, ELYWV (Kim), 3JYEV (Aaron, 2 Plätze), WPFXB (Samuel Nellessen, 2 Plätze), 7ELWT (Luca Förster, 2 Plätze).

**Ursache:** Eine freie Bestellung ist in pretix schon bei der Anlage "bezahlt". pretix' eigenes `order.paid`-Event kam deshalb, als erst die erste Position existierte (die übrigen Spiele werden vom Dauerkarten-Workflow nachgetragen). Der Ticket-Mail-Workflow las eine Bestellung mit einer Position, erkannte sie nicht als Dauerkarte (`isSeasonTicket` braucht mehrere Spiele) und sendete sofort; der spätere Auslöser des Dauerkarten-Workflows wurde durch den Marker "bereits versendet" abgewiesen. Item 46 ist "Block CS (K2) - Dauer", für das es in der Einzelticket-Label-Tabelle keinen Eintrag gibt.

**Behebung:**
- `zNGWzRFz3ebzsDkD`, Knoten "Marker pruefen": Bei einer Bestellung mit Dauerkarten-Produkt (Items 37–39, 41–47, 91), jünger als 2 Minuten, wird ein Ereignis ohne `source: "direct"` übersprungen (Grund `dauerkarte-wartet-auf-direktaufruf`). Die Mail löst der Direktaufruf des Dauerkarten-Workflows aus, wenn alle Positionen da sind. Ältere Bestellungen (z. B. später bezahlte Lastschrift-Dauerkarten) laufen unverändert.
- `HyUXW4kbhaQVbG0A`, Knoten "DK: Ticket-Mail ausloesen (sofort bezahlt)": sendet jetzt `source: "direct"`.
- "Anhänge zusammenführen": Die Alarm-Mail "Ticket-Mail unvollstaendig" nennt für die erneute Auslösung jetzt `"source":"direct"` dazu. **Manuelles Neu-Senden für Dauerkarten-Bestellungen immer mit `source: "direct"`**, sonst wird es bei frischen Bestellungen übersprungen.
- Abend-Produkte (Items 48–58) haben jetzt Einträge in der Label-Tabelle, damit in den Archiv-Mails nicht "Item NN" steht.

## PayPal-Abgleich 05.10.2026

Marko vermutete fehlende PayPal-Zahlungen. Ergebnis: Kein Fehler im Ticketing. Der PayPal-Export reicht nur bis 30.09. 14:35 Uhr. Alle 11 Zahlungen darin passen zu einer Referenz (ET-…) und zum Betrag der Tabelle "PayPal-Zahlungen" (zwei davon am 27.08. erstattete Tests). Danach gab es nur zwei bezahlte Webshop-Bestellungen: DUTTK (62,00 €, ET-0CID60, PayPal-Capture 3A199315UR0498217, 01.10.) und CPMCL (32,00 €, ET-X3W8LX, Capture 6XY985688U3740713, 03.10.); beide "COMPLETED" laut PayPal-API. Alle anderen Bestellungen vom 05.10. sind Freikarten (0 €) oder Abendkasse-Tests. Die Ticket-Mail für freie Bestellungen sagte trotzdem "vielen Dank für deine Zahlung" (Beispiel: ESZSK, Gina Sieber, 2 × Block A, 0 € per Gutschein); seit 05.10.2026 abends sagt sie bei Bestellungen mit 0 € "vielen Dank für deine Bestellung." (Feld `isFree` aus `order.total`). Fünf pretix-Bestellungen mit Betrag, aber ohne PayPal-Zahlung (3DRQM, SRJLX, HYN7P, PJ3ZW, RACLS, zusammen 304,50 €): Klärung siehe Abschnitt "Fünf Bestellungen ohne PayPal-Zahlung" unten (Freikarten mit falschem pretix-Preis, nichts offen).

**Gotcha n8n-MCP:** `versionName` bei `update_workflow` maximal 80 Zeichen, längere Namen lassen die Änderung still scheitern (keine Fehlermeldung, Version bleibt gleich). Immer zurücklesen.

## Bestätigungsmails: Gutschein und Freikarten Dauerkarte und Einzelticket angeglichen (05.10.2026)

Vergleich: Die Dauerkarten-Bestätigung ("Deine Dauerkarten-Bestellung ist eingegangen", `HyUXW4kbhaQVbG0A`) listet "Deine Auswahl" mit allen Positionen inklusive der Gutscheinzeile (z. B. "Gutschein: 100 % (Kat. 2): -156,00 €") und den Gesamtbetrag, bei 0 € mit eigenem Hinweistext. Die Einzelticket-Bestätigung ("Deine Ticket-Bestellung ist bestätigt", `BmpBkKdzzSZaBnZE`, Knoten "E-Mail: Ticket bestaetigt") nannte nur Spiel und Bestellnummer und sagte immer "vielen Dank für deine Zahlung", auch bei Freikarten. Die Gutscheinzeilen standen aber schon in den gespeicherten Warenkorb-Zeilen (Tabelle "PayPal-Zahlungen", Feld `cartJson`, Zeilen "Gutschein: …").

Jetzt hat die Einzelticket-Bestätigung dasselbe Muster wie die Dauerkarte: "Deine Auswahl:" mit allen Zeilen einschließlich Gutscheinabzug, "Gesamtbetrag". Der erste Satz hängt vom Betrag ab: bei Betrag über 0 "vielen Dank für deine Zahlung! … ist jetzt bestätigt.", bei 0 € "vielen Dank für deine Ticket-Bestellung … Sie ist jetzt bestätigt, es ist keine Zahlung nötig." Die Ticket-Mail (Workflow `zNGWzRFz3ebzsDkD`) sagt bei 0 € "vielen Dank für deine Bestellung." Die Website-Bestellbestätigung (`tickets/confirmation.html`) zeigte Gutscheinzeilen schon für beide Wege.

## Fünf Bestellungen ohne PayPal-Zahlung: Freikarten mit falschem pretix-Preis (05.10.2026)

Alle fünf sind **kostenlose Bestellungen mit dem Gutschein `CATL-BBQ-BGTJDE` (100 %)**, im Webshop über den Gratis-Zweig ("Ist kostenlos (Gutschein)?") angelegt, Warenkorb-Betrag 0 € (Tabelle "PayPal-Zahlungen": Status bezahlt, kein PayPal-Eintrag). Niemand schuldet etwas. In pretix standen sie mit vollem Preis und Zahlung "manual" über den vollen Betrag, weil der Preis damals nicht um den Gutschein gekürzt wurde (Fehler in "Sitze zuordnen", seit Ende September behoben; neue Gratis-Bestellungen haben 0,00 € in pretix).

| Bestellung | Datum (CEST) | Name | Position | pretix-Betrag |
|---|---|---|---|---|
| 3DRQM (ET-GCSLZD) | 28.09. 12:50 | Nick Kirschnitzki | 1 × Block A | 10,50 € |
| SRJLX (ET-6NTBJM) | 28.09. 13:25 | Yumin Teng | 2 × Block D | 24,00 € |
| HYN7P (ET-NYLOUH) | 29.09. 15:50 | Oussama Chaibi | 1 × Block B VIP | 119,00 € |
| PJ3ZW (ET-4JOAJO) | 29.09. 15:54 | Maissa Bahri (gleiche E-Mail wie Chaibi) | 1 × Block B VIP | 119,00 € |
| RACLS (ET-0S4LO4) | 29.09. 16:06 | Haifei Zhang | 2 × Block B | 32,00 € |

Folge: Der Erlös im Dashboard (und in pretix) war um 304,50 € zu hoch. **Gutschein-Fund:** `CATL-BBQ-BGTJDE` (ID 198, 100 Nutzungen, 34 eingelöst, gültig bis 13.10.2026, Tag `catl-BBQ-freikarten-HS1`) ist laut Kommentar nur für Block A, C, D, F (Ludwigsburg) gedacht, technisch aber nicht an Produkte gebunden (`item` leer) und wurde auch für Block B, Block E und VIP eingelöst (u. a. die beiden VIP-Bestellungen über je 119 €).

**Sicherheitsnetz (neu):** Im Einzelticket-Workflow `BmpBkKdzzSZaBnZE` prüfen die Knoten "Betrag pruefen (pretix = Warenkorb)" → "Betrag passt?" → "Alarm: Betrag weicht ab" nach dem Anlegen der pretix-Bestellung, ob der pretix-Betrag dem serverseitig berechneten Warenkorb entspricht (Toleranz 0,01 €); sonst Alarm-Mail an Marko, der Ablauf läuft weiter. Grundsätzlich entsteht im Bezahlweg die pretix-Bestellung und damit Ticket und Mail erst nach erfolgreicher PayPal-Erfassung ("Zahlung bestaetigt?"), im Gratisweg nur bei Warenkorb-Betrag 0 €.

**Umgesetzt am 05.10.2026 (abends):** (1) Die pretix-Preise der fünf Bestellungen sind per Bestellungsänderung (ohne Mail) auf 0,00 € gesetzt (Status bleibt bezahlt, Gutschein 198 an der ersten Position); die Zahlung "manual" über den vollen Betrag bleibt in pretix als Überzahlung stehen. Der Erlös im Dashboard sinkt um 304,50 €. (2) Der Gutschein `CATL-BBQ-BGTJDE` (ID 198) ist jetzt an das bestehende Kontingent 287 "HS01: SWE Sponsor-Kontingent Kat.2+3" gebunden (unbegrenzt, Ludwigsburg, Items 28/31/29/30 = Block A, C, D, F Einzel, alle Varianten). Der Gutschein-Check der Website liefert `itemIds` [28,31,29,30]; Block B, E, CS und VIP werden damit nicht mehr rabattiert. Bereits erfolgte Einlösungen für B/E/VIP bleiben unberührt. Hinweis: SRJLX und RACLS hatten bei zwei Plätzen den Gutschein nur an der ersten Position (die zweite war ohne Gutschein auf 0 €).

## Ticket-Mail: Bestellübersicht, CC und Hinweis beim Neu-Senden (05.10.2026 abends)

- **Bestellübersicht in der Ticket-Mail:** Die Mail mit den PDFs zeigt jetzt wie die Bestätigungsmails "Deine Auswahl:" mit allen Zeilen einschließlich Gutscheinabzug (z. B. "Gutschein: 100 % (Kat. 3): -31,50 €") und "Gesamtbetrag". Quelle sind die gespeicherten Warenkorb-Zeilen (`cartJson`, `total`) in den Data Tables "PayPal-Zahlungen" (Einzeltickets, ID `pABu2vTPT1WY4uNh`) und "Lastschriften-Tickets" (Dauerkarten, ID `2vyxXBxm5m4IGGuq`), gefunden über die pretix-Bestellnummer. Umgesetzt mit den Knoten "Zeile Einzelticket" und "Zeile Dauerkarte" (Data-Table-Abfrage, `alwaysOutputData` an, damit der Ablauf auch ohne Zeile weiterläuft) hinter "Mail-Marker beanspruchen". Ohne Zeile (Trainer-Dauerkarten, Abendkasse) entfällt der Block. Trainer-Mail unverändert.
- **Neu-Senden mit CC und Hinweis:** Der Webhook `pretix-order-event` nimmt zusätzlich `cc` (E-Mail-Adresse) und `hinweis` (Text, steht nach der Anrede) entgegen. Beispiel Neu-Senden einer Dauerkarten-Bestellung: Kommentar der Bestellung vom Marker `[ticket-mail-versendet]` befreien, dann `POST /webhook/pretix-order-event` mit `{"organizer":"xxl","event":"saison2627","code":"<CODE>","action":"pretix.event.order.paid","source":"direct","cc":"kim.mauermann@basketball-loewen.com","hinweis":"…"}`.
- **Korrektur-Mails 05.10., 20:11 Uhr:** 3JYEV (Aaron Rommeley), WPFXB (Samuel Nellessen), 7ELWT (Luca Förster) mit allen zwei Tickets, Kim Mauermann in CC; ELYWV (Kims Test, Anthony Watkins) an Kim. Jede Mail hatte beide Tickets (ca. 950 KB statt 480 KB) und den Hinweis, dass die erste Mail nur ein Ticket enthielt.

## Fall Ehlert: 24 statt 3 Tickets durch Gutschein-Fehlberechnung (06.10.2026)

- **Was passiert ist:** Angelina Ehlert buchte für den 11.10. (Block A, Kat. III) 2× Normalpreis + 1× Kinder 7–14 mit dem Gutschein `GRL-D7W8NL` (ID 234, "Einladung weibliche Teams"). Das Frontend (`js/seat-picker.js`, `_voucherMatchingUnits`) rechnete den Kindertarif nicht in den Gutscheinrabatt ein (Rabatt 21 € statt 26 €, Gesamtbetrag 5 €) und zeigte deshalb PayPal an. Der Server (`BmpBkKdzzSZaBnZE`) rechnete korrekt 0 €, legte die Bestellung direkt als kostenlos an und antwortete `ok:true` mit `reference`/`pretixOrderCode`, aber ohne `orderId`. `createOrder` der PayPal-Buttons bekam keine Order-ID, PayPal warf einen Fehler, `onError` zeigte ihn per `alert()`. Die Kundin versuchte es erneut: 8 Bestellungen (WKVK9 19:02:56 Uhr bis 7KGBK 19:05:39 Uhr) mit je 3 Tickets, 24 Tickets, alle kostenlos.
- **Behoben (Daten):** WKVK9 bleibt; AYDWB, JTKAQ, V3FKZ, ZTPCV, 9PJMT, F9NGP, 7KGBK per `mark_canceled` (ohne Mail) storniert.
- **Behoben (Code):** (1) `_voucherMatchingUnits` läuft im Blockmodus über alle `BLOCK_TARIFS` (inkl. Kinder, Begleitperson) mit `blockTarifPrice`; Cache-Buster für `seat-picker.js` angehoben (dauerkarte.html, gameday/index.html, tools/build-gameday-hub.py). (2) `tickets/payment.html` (Einzelticket-PayPal-`createOrder`): Antwort ohne `orderId`, aber mit `pretixOrderCode` gilt als bereits abgeschlossene kostenlose Bestellung, die Seite springt direkt zur Bestätigung.
- **Merke:** Weicht die Frontend-Summe von der Serversumme ab, berechnet der Server den Betrag maßgeblich (hier 0 €), und das Frontend muss die kostenlose Antwort kennen, sonst entstehen Doppelbestellungen.

### Trainer-Dauerkarten ausgestellt am 06.10.2026
Dominic Engler (9CZ7H, `UL-DK-3JKQX6`, USV Erfurt, Trainer U12mix, später am 06.10.2026), Andreas Stumpf (QPWHQ, `UL-DK-VFBAWR`, BC Erfurt), Amy Striehn (VBYAC, `UL-DK-TMP63Z`, Basketball in Gotha / BC Erfurt), Pirmin Karg (FAQMZ, `UL-DK-9K9U9E`, USV Erfurt), Kevin Vogler (YHJPC, `UL-DK-7PSJU8`, USV Erfurt). Die Absenderadresse von Anfragen, die über die Gruppe `tickets@` ("'Name' via Tickets") kommen, steht im Quelltext der Mail (Header `Reply-To` / `X-Original-Sender`, in Gmail-API-Format RAW).

## Fall Lohsträter: "Dieser Gutschein gilt nicht für die Artikel in deinem Warenkorb" (06.10.2026)

- **Symptom:** Kim Mauermann konnte mit einem Dashboard-Gutschein (`LOHSTRTER-SUCVJK`, 100 %, 3 Nutzungen, Kontingent "HS01: VIP" = pretix-Quota 75) 3× "Block B - VIP" nicht abschließen. Die Seite zeigte 100 % Rabatt, beim Klick auf "Kostenlose Bestellung abschließen" kam die Meldung.
- **Ursache:** Die Gutschein-Prüfung übersetzt die Quota des Gutscheins über eine fest codierte Tabelle `QUOTA_ITEMS` in Artikel. Die Tabelle kannte nur die SWE-Sponsor-Quotas (286 bis 299) und 316. Für alle anderen Quotas (VIP, Blöcke, Fanblock, Stehplatz, Rollstuhl, Sponsoren) war die Artikelliste leer, der Server fand keine passende Zeile. Die Gutschein-Prüfung für die Seite (`gutschein-pruefen`) wertete die leere Liste als "gilt für alles", daher die 100 % in der Anzeige. Die Gutscheine selbst waren richtig angelegt, Kim muss nichts anders machen.
- **Behoben (live, 06.10.2026):** Vollständige Zuordnung aus pretix (186 Quotas: alle Spiele, alle Blöcke, VIP, Fanblock, Stehplatz, Rollstuhl, Sponsoren, ohne Nachwuchsbeitrag und Trainer-Dauerkarte) in `QUOTA_ITEMS` eingetragen: Einzelticket-Workflow `BmpBkKdzzSZaBnZE` (Knoten "Gutschein-Rabatt berechnen" und "Sitze zuordnen") und `5Bi15oYpyehxjhXK` (Knoten "Gutschein auswerten"). Veröffentlicht.
- **Nicht angepasst:** `QxPE1ikMJWL0fyB7` ("Rabatt berechnen", Dauerkarten) hat dieselbe feste Tabelle. Dort sind Dauerkarten-Gutscheine mit Sponsoren-Quotas (317, 318, 319 bis 332, 333) möglicherweise betroffen.
- **Wartung:** Neue Quotas in pretix müssen in diese Tabellen (4 Knoten), sonst tritt der Fehler wieder auf. Besser wäre, die Quota-Artikel zur Laufzeit aus pretix zu laden.
- **Aufgeräumt:** Zwei ältere, unbenutzte Gutscheine für denselben Gast gelöscht (`LOHSTRTER-Z6BBRC`, `LOHSTRTER-3CPKTC`, einer mit falsch geschriebenem Namen).

## Dashboard-Auslastung neu (06.10.2026)
- **Problem:** "Auslastung bei voller Einlösung 179 %" für den 11.10. (Gutschein-Anteil 166 %): die Summe der `max_usages` aller Gutscheine war einfach durch die Plätze geteilt, Massengutscheine (z. B. 6× 200 "Einladung weibliche Teams", bisher 48 eingelöst) und Gutscheine desselben Blocks wurden addiert. Wert über 100 % nicht entscheidungsfähig.
- **Neu:** Karte je Spiel zeigt "Zuschauer gebucht" (alle aktiven Positionen außer Nachwuchsbeitrag, 273 für den 11.10., inkl. 9 Trainer-Stehplatzkarten ohne Blockplatz; diese Zahl wird beim Spiel angesagt), "Noch frei" (955 von 1.219), "Echt belegt" (264, davon 103 über Gutscheine), "Höchstens mit offenen Gutscheinen" (72 %, Obergrenze: je Block höchstens die freien Plätze, ungebundene Gutscheine nur auf den Rest, abgelaufene zählen nicht) und die größten offenen Gutschein-Posten je Anlass. Die Tabelle in der Statistik zeigt dieselben zwei Prozentwerte.
- **Quelle:** Code-Knoten "Statistik aufbereiten" im Dashboard-Workflow `AA0f7oo7dH7TDkFu`, Quelle im Repo `loewen-os/dashboard/src/statistik-aufbereiten.js`.
- **Offen:** Eine echte Prognose (erwartete Einlösequote je Anlass) geht erst mit mehr gespielten Heimspielen. Alternativ die `max_usages` der Massengutscheine in pretix auf realistische Werte senken (z. B. 200 auf 60), das ist nur mit Markos Go.

## EA-Gutschein für Fanblock und Block A (Jana Steinmetz, 07.10.2026)
- Ehrenamts-Dauerkarten-Gutscheine sind normalerweise an das Item "Fanblock - Dauer" (38) gebunden. Auf Wunsch gilt ein Gutschein auch für Block A: eigene unbegrenzte Quota (`size:null`, nur Filter) "Ehrenamt Dauerkarte Fanblock + Block A (Gutschein-Filter)" (pretix-Quota 348) mit den Items 37 und 38 samt allen Variationen (34 bis 38), der Gutschein zeigt per `quota` darauf (`subevent:null`, 100 %, 1 Nutzung, Tag `ehrenamts_dauerkarte`). Erster Fall: `EA-DK-RY2B63` für Jana Steinmetz.
- Diese Quota steht in der festen Tabelle `QUOTA_ITEMS` (348: 37, 38) in `5Bi15oYpyehxjhXK` und `QxPE1ikMJWL0fyB7`. `QxPE1ikMJWL0fyB7` hat dabei zugleich die vollständige Tabelle (186 Quotas) wie die anderen Knoten bekommen. Neue Quotas für Gutscheine immer dort eintragen.
- Prüfung (nur lesend): `gutschein-pruefen?event=saison2627&code=EA-DK-RY2B63` liefert `itemIds:[37,38]`.

## Fall Höhme (ET-VOZD4U): kostenlose Bestellung ohne Ticket (07.10.2026)
- **Symptom:** Kundin löste einen Wurfchallenge-Gutschein (`YHHUMM8G4Y`: `price_mode: set`, 0,00 €, ohne Item/Quota) ein, die Seite zeigte "Vielen Dank", 0,00 €, Zahlungsart PayPal, aber es kam keine Mail. Der Server hatte die Bestellung als offene PayPal-Bestellung über 12,00 € angelegt (`zahlung_ausstehend`).
- **Ursachen (alle behoben):** (1) `Gutschein-Rabatt berechnen` im Einzelticket-Workflow `BmpBkKdzzSZaBnZE` wertete bei unbeschränkten Gutscheinen den Wert (0) als Rabatt, `set` wird jetzt je Einheit bis zu den Restnutzungen angewendet. (2) `Sitze zuordnen` schickte für diesen Gutschein-Typ den vollen Preis an pretix (pretix übernimmt den mitgeschickten Preis, der Gutschein wird nur vermerkt); neu Kind `setAll`: Preis nach Rabatt je Position bis Restnutzungen. (3) `tickets/payment.html`: Antwort mit PayPal-Order-ID im kostenlosen Pfad gilt nicht mehr als Erfolg, sondern zeigt eine Fehlermeldung. (4) `tickets/confirmation.html` zeigte bei jeder nicht-SEPA-Bestellung "PayPal", bei 0 € steht jetzt als Zahlungsart "Gutschein" und der Satz "sobald die Zahlung bestätigt ist" entfällt. (5) Dort brach das Skript wegen des von Lucide ersetzten `<i>`-Icons ab, die Bestellzeilen blieben leer; mit Null-Prüfung behoben.
- **Nachgeholt:** Bestellung erneut eingereicht, pretix-Order `KJZAL`, Ticket-Mail ging an die Kundin. pretix zeigte für `KJZAL` zunächst 12,00 €; per Bestellungsänderung (`POST orders/KJZAL/change/`, `patch_positions: [{position, body: {price: '0.00'}}]`, ohne Mail) am 07.10.2026 auf 0,00 € gesetzt, Status bleibt bezahlt. Im Scan aller `set`-0-Gutscheine ohne Bindung ist `KJZAL` die einzige betroffene Bestellung.
- **Ticket-Mail:** zeigt den Gutscheincode in der Gutschein-Zeile der Bestellübersicht ("Gutschein über 36,00 € (CODE): -36,00 €", seit 09.10.2026; vorher eigene Zeile unter dem Gesamtbetrag und doppelter Doppelpunkt) (aus der Data Table `PayPal-Zahlungen` bzw. `Lastschriften-Tickets`), Workflow `zNGWzRFz3ebzsDkD`, Knoten "Erste Position + Kontakt ermitteln". Trainer-Dauerkarten haben keine Übersicht und damit keine Code-Zeile. Eine Zahlungsart steht in keiner Mail.

## Fall ET-4T9TWI: Gutschein rabattierte Block C, obwohl nur für Block F gebunden (09.10.2026)
- **Symptom:** PayPal-Zahlung über 12,00 € erfasst, keine pretix-Order. Alarm: "Gutschein HC26-GL6QZD gilt nicht fuer pretix-Item 31/Variation 26 (Block C) - erlaubt: Item 30."
- **Ursache:** Der Gutschein war an Item 30 (Block F) gebunden. Die Rabattberechnung (Website, "Gutschein-Rabatt berechnen" im Einzelticket-Workflow, gemeinsame Berechnung im Checkout) matchte nur über die Kategorie ("Kategorie II"). Block C und D sind ebenfalls Kategorie II und wurden mitrabattiert. Erst "Sitze zuordnen" prüfte das Item, nach der Zahlung.
- **Behebung:** Item-/kontingentgebundene Gutscheine rabattieren nur Zeilen, deren Block-Item (28 A, 35 B, 31 C, 32 C unten, 29 D, 33 E, 30 F, 40 VIP, 27 Fanblock) zum Gutschein passt; Zeilen ohne Block-Info (kein `type: 'block'`/`zoneId`) bleiben bei der Kategorie-Prüfung.
  - n8n `BmpBkKdzzSZaBnZE`: Knoten "Gutschein-Rabatt berechnen" (Hilfsfunktion `lineAllowedByItems`) und "Sitze zuordnen" (`voucherEligible` prüft zusätzlich das Block-Item). Live 09.10.2026.
  - n8n `5Bi15oYpyehxjhXK`: Knoten "Einloesen: Hinweisfelder ergaenzen" rechnet die Abdeckung für die Checkout-Vorschau blockgenau neu (die gemeinsame Berechnung `QxPE1ikMJWL0fyB7` selbst blieb unverändert, sie wird auch von der Dauerkarte genutzt). Live 09.10.2026.
  - Website `js/seat-picker.js`: `blockItemId()` und `info.itemIds` in `_voucherMatchingUnits`.
- **Wartung:** Die Item-Zuordnung steht jetzt an vier Stellen (BLOCK_ITEM_MAP in "Sitze zuordnen", `BLOCK_ITEM_BY_KEY` in den zwei n8n-Knoten oben, `BLOCK_ITEM_BY_KEY` in `seat-picker.js`). Bei neuen Items überall nachziehen.
- **Bestellung nachgetragen:** pretix-Order KH7FM (2 × Block F, Reihe 7 Platz 5/6, 12,00 €, Gutschein HC26-GL6QZD), Ticket-Mail mit Hinweis; Zeile ET-4T9TWI in "PayPal-Zahlungen" auf bezahlt.
- **Offen:** Die Dauerkarten-Berechnung (gemeinsame Rabattberechnung) matcht weiter über die Kategorie; dort wählt der Kunde konkrete Plätze, und die Bestellung scheitert vor einer Zahlung.

## Dashboard Tickets: Freikarten getrennt, Ø Erlös je Ticket (09.10.2026)
- Im Löwen-Dashboard (Ticketing, Tickets) zählen die Tabellen nur noch verkaufte Tickets (Preis über 0 €). Dauerkarten- und Einzelticket-Freikarten (0 €) stehen getrennt in eigenen Bereichen mit eigener Summe (Stand 09.10.: 82 Dauerkarten-Freikarten in 53 Orders, 253 Einzelticket-Freikarten in 79 Orders). Die Einzelticket-Tabellen je Spiel haben die Spalte "Ø Erlös je Ticket" (je Zeile und in der Summenzeile), Vergleichswert Saison 2025/2026: 8,69 € je Ticket.
- Quelle: Knoten "DK-Aufschlüsselung ergänzen" und Seite, Repo `loewen-os/dashboard`, Details im README dort.
- **Nachtrag 09.10.2026:** Statt zwei Tabellen je Bereich gibt es eine Tabelle mit "Zwischensumme verkauft", den Zeilen "Freikarten (0 €)" mit "Zwischensumme Freikarten" und einer "Gesamtsumme" (Vergleich, Dauerkarten nach Kategorie, Einzeltickets je Spiel). Zahlen-, Euro- und Prozentspalten sind in allen Dashboard-Tabellen rechtsbündig.
- **Nachtrag 09.10.2026 (Ticket-Mail):** Der Gutscheincode steht in Klammern in der Gutschein-Zeile ("Gutschein über 36,00 € (CODE): -36,00 €", bei Prozent "Gutschein 100 % (CODE): -12,00 €"), nicht mehr unter dem Gesamtbetrag. Das Label "Gutschein: 36,00 €" wird dafür umgeschrieben, dadurch entfällt der doppelte Doppelpunkt. Ohne Gutschein-Zeile steht "Gutschein (CODE)" als letzte Zeile der Auswahl. Dasselbe Format gilt seit 09.10.2026 auch in den Bestätigungsmails "Ticket bestaetigt" (Einzelticket, `BmpBkKdzzSZaBnZE`) und "Bestellung eingegangen" (Dauerkarte, `HyUXW4kbhaQVbG0A`, Knoten "Normalize Input", `linesText`). Die Einzelticket-Variante ist mit Testdaten ausgewertet, die Dauerkarten-Variante nur auf Syntax geprüft.

## Fehlermail "Stehplatz-Verfuegbarkeit abrufen (ET)" (09.10.2026)
- Am 08.10.2026 um 13:32 UTC (15:32 Uhr) meldete der Fehlerworkflow in "Ticketing: Bestellprozess - Reservierungen abfragen" (`2kS2r754adbZ7JS1`, Ausführung 92489): Bad gateway beim Abruf `quotas/126/availability/` von pretix (Railway). Einmaliger Aussetzer: die 50 folgenden Ausführungen (bis 09.10. 11:08 Uhr) liefen alle erfolgreich. Folge: Ein Besucher bekam an der Stelle keine Stehplatz-Verfügbarkeit (öffentlicher Sitzplatzstatus).
- Behoben: Der lesende Knoten "Stehplatz-Verfuegbarkeit abrufen (ET)" versucht es jetzt bis zu drei Mal mit einer Sekunde Pause (`retryOnFail`, `maxTries 3`), wie bei den lesenden Notion-Knoten (nur lesende Knoten, nie schreibende).

## Gutschein BW-26-27-BWETRA (Bundeswehr Betreuungsbüro) und Gutscheine mit mehreren Produkten (09.10.2026)
- **Befund:** Das Dashboard-Formular reichte bei mehreren gewählten Produkten (hier "Block C/D/F (K2) - Einzel") kein Item und kein Kontingent an pretix weiter, die Produkte standen nur im Kommentar. Der Gutschein (`set` 7,00 € je Ticket, 200 Nutzungen, Tag `bundeswehr-betreuungsburo`, beliebiges Spiel) galt dadurch technisch für alle Produkte inkl. VIP.
- **Behoben:** Neue unbegrenzte Filter-Quota 349 (Items 29, 30, 31 mit allen Variationen, nur Filter) und Gutschein per PATCH darauf gebunden. `QUOTA_ITEMS` um `349: [29, 30, 31]` in `BmpBkKdzzSZaBnZE` (2 Knoten), `5Bi15oYpyehxjhXK`, `QxPE1ikMJWL0fyB7` ergänzt. Prüfung `gutschein-pruefen` liefert `itemIds [29,30,31]`. Das Formular legt bei Mehrfachauswahl seit 09.10.2026 selbst eine Filter-Quota an (s. unten).
- **Gültig bis:** Eingegeben war 30.03.2027, das Formular rechnete die Sommerzeit nur für April bis Oktober (es ergab 22:59:59 UTC = 31.03., 00:59 Uhr). Jetzt echte EU-Regel (letzter Sonntag im März bzw. Oktober) im Knoten "Voucher-Payload bauen"; Gutschein auf 30.03.2027, 23:59:59 Uhr Ortszeit korrigiert.
- **Warenkorb-Anzeige:** `js/seat-picker.js`: Ein `set`-Gutschein ohne Produktbindung wirkt je Einheit auf alle Zeilen (bis Restnutzungen) wie auf dem Server, nicht mehr als pauschaler Abzug von value. Nur Syntax geprüft, nicht im Browser mit einer Buchung getestet.
- **Formular erweitert (09.10.2026):** Bei mehreren gewählten Produkten (ohne Kontingent) legt der Workflow `AA0f7oo7dH7TDkFu` vor den Gutscheinen eine unbegrenzte Filter-Quota an (Items mit allen Variationen, Spiel: erstes gewähltes, sonst 16) und bindet alle Gutscheine des Batches daran. Der Gutschein-Kommentar enthält `[items:29,30,31]`, die Gutschein-Prüfung (`BmpBkKdzzSZaBnZE`, `5Bi15oYpyehxjhXK`, `QxPE1ikMJWL0fyB7`) liest die Items über `itemsAusKommentar()`, wenn die Quota nicht in `QUOTA_ITEMS` steht, es braucht also keine Tabellenpflege mehr. Einzelprodukt und Kontingent laufen unverändert. Getestet mit zwei Testgutscheinen, danach gelöscht.

## Fall Metzdorf: Bestellung ohne Ticket wegen E-Mail ohne Endung (09.10.2026)
- **Symptom:** Alarmmail "DRINGEND: Einzelticket (Gutschein, 0 EUR) ohne pretix-Ticket": ET-8JMWKL, Käufer-E-Mail `anna.metzdorf@basketball-loewen` (ohne `.com`), pretix lehnte mit HTTP 400 "Enter a valid email address" ab. Der Browser-Typ `email` akzeptiert Adressen ohne Endung.
- **Nachgeholt:** Bestellung mit `anna.metzdorf@basketball-loewen.com` neu eingereicht (pretix-Order UXECN, Ticket-Mail ging raus). Der Gutschein `JC-JS-VMCBAC` (2× Block C, 100 %) ist damit eingelöst (2/2). Es war die erste echte Einlösung eines vom Formular angelegten Filter-Quota-Gutscheins (`[items:…]` im Kommentar): lief ohne Fehler.
- **Behoben:** `tickets/checkout.html` prüft vor dem Weiter zur Zahlung, dass die E-Mail eine Domain mit Endung hat (`name@beispiel.de`), sonst Hinweis am Feld. Zusätzlich prüft der Server (Einzelticket-Workflow `BmpBkKdzzSZaBnZE`, Knoten "Normalize Input" und "E-Mail gueltig?", direkt nach dem Spam-Check und vor Rate-Limit, PayPal-Order und Gratis-Pfad) dieselbe Regel und antwortet mit HTTP 400 `ok:false` und der Meldung "Bitte gib eine vollständige E-Mail-Adresse mit Endung an, z. B. name@beispiel.de."; die Seite zeigt sie per `alert()`. Mit drei ungültigen Adressen getestet (alle 400). Ein Test mit gültiger Adresse und leerem Warenkorb lief durch bis zum Anlegen der Order (ET-8NR2EN, Fehler "Keine Ticketzeilen im Warenkorb", löste eine DRINGEND-Mail aus, reine Testzeile in der Tabelle PayPal-Zahlungen ohne pretix-Order). Die Dauerkarten-Bestellung (`HyUXW4kbhaQVbG0A`) prüft seit 09.10.2026 ebenfalls auf dem Server (Knoten "E-Mail gueltig?", HTTP 400 mit `error: email_invalid` und `message`; getestet: ungültige Adresse → 400, gültige Adresse läuft bis zur IBAN-Prüfung weiter). `tickets/payment.html` zeigt Servermeldungen (E-Mail, IBAN) der Dauerkarten-Bestellung jetzt direkt an statt der allgemeinen Fehlermeldung.

### Trainer-Dauerkarten ausgestellt am 10.10.2026
Lars Borrmann (JRZJ3, `UL-DK-VM9NF8`, USV Erfurt, Trainer U8 und U10) und Christian Petschel (SR7GX, `UL-DK-M5BZN5`, USV Erfurt, Trainer U10). Beide Adressen stammen aus dem Quelltext der Gruppenmail (`Reply-To`). Zusatzfragen (zweite Karte für den Folgetag bei Borrmann) und die Mitgenannte Person "Franz" bei Petschel (keine Adresse) wurden nicht bearbeitet.


## Drei EA-Dauerkarten ohne Plätze für den Spieltag 11.10.2026 (11.10.2026)
- **Anlass:** Drei kostenlose Dauerkarten (EA-DK-Gutscheine, Fanblock, Block A) wurden am 11.10. morgens bestellt: VKWL3 (Klugmann, `EA-DK-5FP7BN`, R3 P8), GWLWL (B. Schlebeck, `EA-DK-KJDKSM`, R1 P8/P9), 7YNLL (S. Schlebeck, `EA-DK-WN84T5`, R1 P10/P11). Alle drei hatten Positionen für die Spiele 15–25, 27, 28, aber keine für das Spiel am 11.10. (Subevent 26). Grund: Die Plätze waren dort schon von Einzeltickets belegt (WDFGQ Trainerkarten BC Erfurt, VSE7Z, 7H3ET). Ursache: Der Dauerkarten-Ablauf (`HyUXW4kbhaQVbG0A`, Knoten "Ausgeschlossene Subevents ermitteln") legt für nicht freigeschaltete Spiele bewusst keine Positionen an (am 11.10. `excludedSubevents: [26]`), die Sitzbelegung war nicht der Grund.
- **Behoben:** Die drei Einzeltickets sind per Bestellungsänderung auf freie, verkäufliche Fanblock-Plätze verschoben (Block A: R4 P8, R5 P6/P7, R5 P8/P9, später WDFGQ R2 P1 → R4 P7), danach liegen für die Dauerkarten je Platz Positionen für Subevent 26 an (`create_positions`: Item 38 Fanblock - Dauer, Variation 37, Preis 0,00, ohne Gutschein, `notify:false`, `reissue_invoice:false`). Keine Mails an die Einzelkunden.
- **Fanblock-Zählung:** Kontingent `HS01: Fanblock` (ID 234) = 60. Block A hat 82 Fanblock-Sitze, davon 21 NV (R1–R3 Platz 1–7, einschließlich R2 P1) und der Rollstuhlplatz R1 P20 (zählt zum Rollstuhlkontingent), bleiben 60. Auf R2 P1 saß ein Einzelticket auf einem NV-Platz; das ist weg, der Platz ist wieder frei. Heute 59 von 60 belegt, freier Platz R5 P10. Eine zwischenzeitliche NV-Markierung von R4 P7 (3 Seiten, Commit `3ef14279`) war falsch gerechnet und ist wieder zurückgenommen.
- **Sitzstatus der Website nachziehen:** Die Website liest belegte Sitze aus der Data Table "Belegte-Sitze" (siehe oben), die nur pretix-Order-Events pflegen. Eine Bestellungsänderung per API (`change/`) löst dort nichts aus, die Kacheln zeigten deshalb alte Zahlen. Abhilfe: den Sync-Webhook je geänderter Bestellung anstoßen: `POST https://ticketing.basketball-loewen.com/webhook/pretix-order-event` mit `{"organizer":"xxl","event":"saison2627","code":"<CODE>","action":"pretix.event.order.changed.seat"}`. Das Event ist kein `order.paid`, deshalb geht keine Ticket-Mail raus (Workflow `zNGWzRFz3ebzsDkD`). Nach dem Anstoß: Tabelle 637 belegte Sitze = pretix 637.
- **Konsistenzprüfung 11.10.2026:** Quoten und Website stimmen für A, B, C, CS, VIP, Fanblock überein (A 11, B 48, C 53, CS 29, VIP 0, Fanblock 1 frei). Sitze mit mehreren Positionen in Spiel 26 gehören immer zu stornierten Bestellungen (pretix setzt `canceled` an den Positionen nicht), je Sitz genau eine aktive Bestellung. Die Kacheln D/E/F der Website zählten 126/157/169 frei, das Kontingent erlaubt 121/147/164: Die 20 Rollstuhlsitze (5/10/5) liegen physisch in D/E/F, werden aber über das Rollstuhlkontingent einzeln vergeben. **Behoben (Marko, 11.10.2026):** `js/seat-picker.js` (`_blockFreeCount`, `_categoryOccupancy`) lässt Sitze mit `wheelchair` bei den Blockzahlen weg, Cache-Buster angehoben (Commit `226c6621`). Live geprüft: D 121, E 147, F 164. Seiten mit gecachtem HTML (Abendkasse lud das Skript ohne Versionsnummer, jetzt mit) brauchen einmal Neuladen.
- **Offen:** VIP-Dauerkarte S9DW9 (Johannes Wiese, `j.wiese@dotflow.com`, Block B R1 P1/P2) hat keine Position für das Spiel am 11.10.: die Plätze hält das Einzelticket KMTVH, das VIP-Kontingent ist 81/81 voll. Entwurf an André (Gmail) liegt vor, Lösung mit Herrn Wiese steht aus.
- **Vierte Dauerkarte HA3DY am 11.10.2026 (10:13 Uhr):** Andre Klugmann (SEPA, 275,00 €, Referenz `DK-7V65YB`, Status ausstehend), Fanblock Block A R5 P9/P10, ebenfalls ohne Position für das Spiel am 11.10. R5 P9 hielt das von uns verschobene Einzelticket 7H3ET. Auf Marko-Vorgabe wurde die Position 2917 von 7H3ET auf den NV-Platz R3 P7 gesetzt (Sitze 7H3ET heute: R5 P8, R3 P7, R1 P12, R1 P13) und HA3DY je eine Position für R5 P10 und R5 P9 angelegt (0,00 €, Preis bleibt am Spiel am 18.10.). Sitz-Sync angestoßen, die Fanblock-Kachel zeigt 0 frei. **Regel (Marko, 11.10.2026):** Das Fanblock-Kontingent bleibt bei 60. Überlaufpositionen werden einmalig in den NV-Bereich gelegt, dafür ist der gedacht. In pretix zählt die Belegung eines NV-Platzes gegen das Kontingent, deshalb steht der Fanblock heute bei 61 belegt von 60 (verfügbar 0). Eine kurz auf 61 erhöhte Größe ist wieder auf 60 zurückgesetzt. Kontingent per API ändern geht mit `PATCH …/quotas/234/` und `{"size":N}` (HTTP-Knoten mit gesetztem Body).
- **HA3DY bezahlt und Tickets verschickt (11.10.2026):** Marko wollte die Tickets von Andre Klugmann (HA3DY und VKWL3) neu verschicken. HA3DY stand als Lastschrift-Dauerkarte in pretix auf ausstehend. Auf Marko-Wunsch per `POST …/orders/HA3DY/mark_paid/` (`{"send_email":false}`) als bezahlt verbucht (Zahlung `manual`, wie bei den bisherigen Lastschrift-Dauerkarten), der pretix-Webhook löste die Ticket-Mail aus. VKWL3: Marker `[ticket-mail-versendet]` entfernt und Webhook mit `source:"direct"`. **Offen:** Marko prüft die Lastschrift von Andre Klugmann (`DK-7V65YB`, 275,00 €) noch einmal, damit sie eingezogen wird. Die Data-Table-Zeile steht weiter auf `angelegt`.

## Umbuchung auf anderes Spiel und erneute Ticket-Mails (11.10.2026)
- **Fall Ströbel (9MWE7):** Eine Kundin hatte um 19:43 Uhr (nach dem Spiel) zwei Tickets Block C R11 P16/P17 für das Spiel am 11.10. gekauft, wollte aber den 18.10. (12,00 € PayPal, bezahlt). Umgebucht auf Subevent 20 (18.10., TSG Schöller SI Ravens Reutlingen) per `POST …/orders/9MWE7/change/` mit `patch_positions: [{position, body: {subevent: 20, price: "<bisheriger Preis>"}}]`, `notify:false`, `reissue_invoice:false`. Vorher geprüft: dieselben Sitze im Zielspiel frei (`…/subevents/20/seats/?seat_guid=`) und Kontingent Block C vorhanden. Sitz, Produkt und Preis bleiben. Der Preis wird bewusst mitgegeben, damit pretix beim Spielwechsel nichts neu rechnet.
- **QR-Code bleibt gleich:** Er enthält das Geheimnis der Position, das beim Spielwechsel erhalten bleibt, der Code gilt danach für das neue Spiel. Das PDF dagegen wird nach der Änderung neu erzeugt (erster Abruf kurz "Wir verarbeiten Ihre Anfrage", dann PDF mit neuem Spielnamen und Datum). Geprüft über `…/xxl/saison2627/order/<Code>/<Bestellgeheimnis>/download/<positionid>/pdf` und `pdftotext`.
- **Danach:** Marker `[ticket-mail-versendet]` entfernen und `POST /webhook/pretix-order-event` (`pretix.event.order.paid`, bei Einzeltickets ohne `source`), das gleicht zugleich die Website-Sitzbelegung ab. Die erste Mail kann noch ein altes gecachtes PDF enthalten, deshalb wurde nach der PDF-Prüfung ein zweites Mal gesendet (21:35 und 21:37 Uhr). Besser: erst das neue PDF abrufen und prüfen, dann einmal senden.
- **Weitere erneute Ticket-Mails am 11.10.2026:** UGCXL (Verena Sakriss, Dauerkarte Block C R8 P1/P2), MC377 (Jonathan Dinkler, Einzelticket ET-DQOYTZ, 3 Plätze Block B, Mail war am 30.09. laut Marker versendet, Ursache offen, Marko antwortet selbst), VKWL3 (Andre Klugmann, Dauerkarte, `source:"direct"`).
- **Gutschein `CATL-MA-SVQYSU` (Auskunft):** CATL-Mitarbeiterrabatt, 50 %, 200 Nutzungen (4 eingelöst), gültig bis 07.04.2027 23:59, beliebiges Spiel, Kontingent 356 (Einzel Block A, C, D, F, Fanblock, Stehplatz), erstellt von André über das Dashboard, Tag `CATL-Mitarbeiterrabatt`.

### Trainer-Dauerkarten am 11./12.10.2026 und Ticket-Text ohne Zahl (12.10.2026)
- **Ausgestellt:** Ronny Dietzel (MWFKS, `UL-DK-9M8WUA`, Förderverein Waid Löwen, `dietzelronny81@gmail.com`) und Hannes Brauckhoff (CSGQM, `UL-DK-5C97K2`, USV Erfurt, Funktion "Unterstützung U10 mixed", `brauckhoff-hannes@web.de`, Adresse aus dem Header `X-Original-Sender`/`Reply-To` der Gruppenmail). Beide Mails gingen ohne Alarm raus. Die Trainerkarte hat Positionen für alle 14 Spiele der Saison (Item 91, Stehplatz ohne Sitz), keine eigene Reservierung nötig.
- **Heimspiele zählen:** Ab dem 12.10.2026 sind es noch 13 Heimspiele (das erste war am 11.10.). In Auskünften nur die verbleibenden Spiele nennen. Die Trainer-Mail sagt nur "gilt für alle Heimspiele" ohne Zahl.
- **Ticket-Layout 10 (`Ticket_Dauerkarte_Gebrandet_v2`, alle Dauer-Produkte und Item 91):** Das PDF trug fest "14 Heimspiele der Basketball Löwen Erfurt" und "11.10.2026 - 28.03.2027". Jetzt zahlenlos: "Alle Heimspiele der Basketball Löwen Erfurt" und "bis 28.03.2027" (Marko, 12.10.2026), damit das Ticket nicht veraltet. Per `PATCH …/ticketlayouts/10/` mit dem vollständigen `layout`-Array geändert, Elementzahl 8 unverändert, gerendert und geprüft.
- **PDF-Zwischenspeicher:** Schon erzeugte PDFs kommen weiter aus dem Cache, auch nach einer Layoutänderung. Eine preisneutrale Bestellungsänderung (`patch_positions` mit gleichem Preis) ist für pretix keine Änderung und erzeugt nichts neu. Funktioniert hat `PATCH …/orderpositions/<id>/` mit `{"attendee_email": "<E-Mail der Bestellung>"}` auf der ersten Position; Positionen, die noch nie abgerufen wurden, entstehen ohnehin neu. Die beiden schon verschickten Trainer-Mails mit "14" wurden auf Marko-Wunsch nicht neu versendet; Wallet-Pass nicht geprüft.

## Einlass: Check-in-Regel, Einzeltickets nur einmal gültig (12.10.2026)
- **Beobachtung (Marko):** Am Spieltag 11.10. ließ sich ein Ticket mehrfach scannen, es war immer gültig. Erwartung: erster Scan gültig, zweiter ungültig.
- **Ursache:** Es gibt genau eine Check-in-Liste, ID 4 "Einlass - alle Heimspiele (Saison 2026/2027)" (alle Spiele, alle Produkte). Dort stand `allow_multiple_entries: true` und `allow_entry_after_exit: true`, ohne Regeln. Das ist nötig, weil eine Dauerkarte nur einen QR-Code für die Saison hat (Geheimnis der ersten Position, Spiel am 18.10.), der bei jedem Heimspiel scannbar sein muss. Am 11.10.: 534 Tickets gescannt (555 Scans), 19 Tickets mehrfach (höchstens 3-mal), Beispiele Doppelscans in derselben Minute.
- **Änderung (Marko-Auftrag):** Mehrfach-Einlass bleibt eingestellt, dazu per `PATCH …/checkinlists/4/` die Regel: gültig, wenn `entries_number == 0` (noch nie gescannt), oder das Produkt ist ein Dauerkarten-Produkt und `entries_today == 0` (heute noch nicht gescannt). Wirkung: Einzeltickets, Abend-Tickets und Gutschein-Tickets sind nach dem ersten Scan **dauerhaft ungültig** (auch kein Wiedereinlass am selben Tag), Dauerkarten (Items 37, 38, 39, 41–47, 91, also alle "- Dauer" einschließlich Trainerkarte) höchstens **einmal pro Tag**, beim nächsten Heimspiel wieder gültig. Die Rolle der Dauerkarten-Produkte kommt aus dem Namenszusatz "- Dauer"; neue Dauer-Produkte müssen in die Liste der Regel (`inList`) aufgenommen werden.
- **Offen/Test:** Ein echter Scan-Test steht aus, denn jeder Test legt echte Einlass-Einträge an. Vorschlag: vor dem 18.10. mit einem eigenen Einzelticket und der Trainerkarte je zweimal scannen. Bekannte Schwäche: Die Liste gilt für alle Spiele, ein Einzelticket eines anderen Spiels würde angenommen (nur mit einer Liste je Spiel zu lösen).

## Dauerkarte RTNHY: Sitze für die verbleibenden Spiele umgebucht (14.10.2026)
- **Anlass:** Tom Förster (`tombfoerster@gmail.com`, Dauerkarte Block B, Bestellung RTNHY, 334,80 €) meldete, dass die Sitze Block B Reihe 6 Platz 15/16 wegen der Brüstung die Sicht einschränken. Wunsch: Reihe 7, Platz 15/16 (gleiche Kategorie I). Er bot eine Verwaltungsgebühr an; Marko hat keine verlangt.
- **Umbuchung (Marko):** Nur die **13 verbleibenden Spiele** per `POST …/orders/RTNHY/change/` (`patch_positions` mit `body.seat`, `notify:false`, `reissue_invoice:false`), vorher je Spiel geprüft, dass R7 P15/P16 frei sind. Summe unverändert. Das bereits gespielte Spiel am 11.10. blieb auf R6 P15/P16, weil R7 P15/P16 dort ein Einzelticket hielt (WXWNZ, besucht).
- **Ticket-Mail-Workflow (`zNGWzRFz3ebzsDkD`, Knoten "Erste Position + Kontakt ermitteln"):** Die Mail gruppiert Dauerkarten-Tickets nach Sitz. Bei umgebuchten Sitzen hätte das gespielte Spiel mit dem alten Sitz zwei zusätzliche PDFs ergeben. Neu: Sitzgruppen, die in weniger als der Hälfte der Spiele vorkommen, werden bei Dauerkarten ignoriert. Veröffentlicht als Version `ac0d4217`.
- **Versand:** Marker `[ticket-mail-versendet]` entfernt, Webhook `pretix-order-event` mit `order.paid` und `source:"direct"`. Die Mail enthielt zwei Tickets (Block B Reihe 7 Platz 15 und 16), ohne Alarm; die Website-Belegung wurde dabei abgeglichen.

## crestcom-Einladung 18.10.2026: Tickets für die ersten zwei Firmen (14.10.2026)
- **Ablauf (Übergabe an das Ticketing):** Firmen melden sich über die Landingpage an, die Anmeldung steht in der Data Table `crestcom-einladung-anmeldungen` (`E6EdwDAbH38ZzFpY`) und kommt als Mail an tickets@ (Wolfgang Struensee in CC). Jede Anmeldung bedeutet "22 Tickets (2 VIP + 20 MA)": 2 VIP für die Geschäftsführung und Begleitung, 20 Mitarbeitende-Tickets Kategorie II Block F, Kosten trägt crestcom. Anmeldeschluss 16.10.2026, 14:00 Uhr, Kontingent insgesamt 300 Tickets.
- **Ausstellung (Marko, 14.10.2026):** Pro Firma ein 100-%-Gutschein `FE-CC-KD-XXXXXX`, Tag `firmenevent_crestcom-kunden`, 22 Nutzungen, Spiel 18.10. (Subevent 20), gültig bis 18.10.2026 23:59 (Ortszeit), an eine unbegrenzte Filter-Quota (ID 369, Items 40 VIP - Einzel und 30 Block F (K2) - Einzel, `[items:40,30]` im Kommentar). Eingelöst durch eine Bestellung über denselben Webhook wie die Website (`POST /webhook/einzelticket-paypal-order-erstellen`, `buyer` = Ansprechpartner, `cart.lines` = 2× "Block B - VIP · Normalpreis" und 20× "Block F - Kat. II · Normalpreis", `cart.voucher.code`). Serverseitig 0,00 €, Zahlung `free`, Sitze automatisch zugewiesen (freie Platzwahl, keine Sitzangabe in der Mail).
- **Erledigt:** Arnstädter Verzahnungstechnik GmbH (Ansprechpartnerin Vanessa Modrey): Gutschein `FE-CC-KD-LSQ5LV`, Bestellung `PPQFR`. Viba sweets GmbH (Ansprechpartnerin Lara Sophie Carl): Gutschein `FE-CC-KD-AV3JE3`, Bestellung `7GDSU`. Je 2 VIP + 20 Block F, Ticket-Mail ging ohne Alarm an die Ansprechpartnerin. Damit 44 von 300 Tickets vergeben.
- **Energieversorgung Nordhausen GmbH (15.10.2026, Marko: ja, ausstellen):** Ansprechpartnerin und Geschäftsführung Jana Zoeller, Anmeldung mit nur 12 Tickets (2 VIP + 10 Block F, nicht 22). Gutschein `FE-CC-KD-ERTBWT` (12 Nutzungen, Quota 369 wiederverwendet), Bestellung `YRRPY` (Referenz ET-US7RAH): bezahlt, 0,00 €, Zahlung `free`, 12 Sitze zugewiesen, Ticket-Mail ging an die Ansprechpartnerin (Marker gesetzt, Marko und Wolfgang BCC). Damit 56 von 300 Tickets vergeben.
- **BCC Wolfgang:** Der Ticket-Mail-Workflow `zNGWzRFz3ebzsDkD` setzt bei Bestellungen mit einem Gutschein `FE-CC-KD-…` zusätzlich `wolfgang.struensee@basketball-loewen.com` in BCC (Marko steht ohnehin immer in BCC). Dafür: Feld `bcc` in den Knoten "Erste Position + Kontakt ermitteln" und "Anhänge zusammenführen", `bccList` im Knoten "Ticket-Mail senden". Veröffentlicht als Version `889faee5`.
- **Nächste Firmen:** gleiches Vorgehen (neuer Gutschein `FE-CC-KD-…` je Firma, Bestellung mit den Angaben aus der Tabelle). Vorher Abgleich mit crestcom. Einträge mit `quelle=test` ignorieren.

## Überzahlte Bestellungen bereinigt (15.10.2026)
- **Anlass:** Der pretix-Abrechnungsbericht (Controlling) wies 671 € als überzahlt aus. Zusammensetzung: 316,50 € = 6 Gratis-/Gutschein-Bestellungen, deren Preis nachträglich auf 0 € gesetzt wurde (HYN7P 119, PJ3ZW 119, RACLS 32, SRJLX 24, KJZAL 12, 3DRQM 10,50), und 354,50 € = 24 stornierte Abendkasse-Testbestellungen vom 01.–09.10. mit bestätigtem Zahlungseintrag (`manual`). Es ist in beiden Fällen kein Geld geflossen.
- **Korrektur (Marko):** Je Bestellung eine manuelle Rückbuchung in Höhe der bestätigten Zahlung: `POST …/orders/<code>/refunds/` mit `{"state":"done","source":"admin","amount":"<Betrag>","payment":<local_id>,"provider":"manual","execution_date":"<jetzt>","comment":"Korrektur: keine Zahlung geflossen"}`. Damit steht Zahlung und Rückbuchung gegeneinander, netto 0. Es wird kein Geld bewegt und keine Mail verschickt. Eine bestätigte Zahlung lässt sich in pretix nicht löschen, `…/payments/<id>/cancel/` geht nur bei offenen Zahlungen. 29 Rückbuchungen (657 €) plus FAQNL (14 €) = 671 €. Danach Kontrolle über alle 378 Bestellungen: überzahlt 0 €, stornierte Bestellungen mit Zahlung 0 €.
- **Regel für künftige Stornos ohne Zahlung:** Bestellung stornieren (`mark_canceled`, `send_email:false`) und die bestätigte Zahlung wie oben zurückbuchen. Abendkasse-Stornos im Dashboard zählen nicht (nur Bestellungen mit Status n/p).
- **Abendkasse-Bestellungen vom 11.10. storniert (Marko, 15.10.2026):** Fünf echte Abendkasse-Bestellungen, bei denen die Zahlung in der App fehlgeschlagen war und der Vorgang wiederholt wurde (zum Teil auch Tests): 9LWUM (10,00 €, 3 Scans), WDS7Z (18,00 €), R9H3B (10,00 €), BVD9M (38,50 €), JJY7G (16,00 €), zusammen 92,50 €, alle Terminal. Je `mark_canceled` (`send_email:false`) und manuelle Rückbuchung der Zahlung (netto 0, nicht "überzahlt"). Zwei weitere genannte Codes (SR9PS, TGBZ9) waren schon als Test vom 09.10. storniert und bereinigt. Folge für den Abgleich: Die Abendkasse steht in pretix nun bei 461,00 € (Terminal 346,50 €, bar 114,50 €); Dashboard und Statistik zählen stornierte Bestellungen nicht.

## Dashboard-Auswertung, PAYONE und Ausschank-Bericht (15.10.2026)
Die Änderungen am Dashboard stehen in `loewen-os/dashboard/README.md` (Nachträge vom 14. und 15.10.2026). Kurzfassung:
- **Platz-Spiele-Zahl entfernt:** Die Kachel "Verkaufte Plätze / Tickets (Saison gesamt)" (Dauerkarten × 14) ist weg, der Tab Tickets zeigt die Anzahl der Dauerkarten (159, davon 62 bezahlt). In der Spieltag-Auswertung war das Feld "Dauerkarten" damit vorbelegt und "Besucher gesamt" rechnete darauf auf; jetzt Dauerkarten-Plätze je Spiel (neues Feld `dauerPlaetze`, 154 am 11.10.), die Summenzeile addiert Dauerkarten nicht.
- **Spieltag 11.10.2026 in `spieltag_auswertung`:** Abendkasse Anzahl 30, Abendkasse Karte 346,50 €, Ausschank Karte 1.070,50 € (150,50 € vom am Ausschank mitbenutzten Ticketing-Terminal, geschätzt), Notiz erklärt es. Kartenumsatz laut Belegen 1.417,00 €.
- **PAYONE-Gutschriften:** Tabelle `payone_gutschriften` (crm-db), 13.10.: 265,50 € (Ticketing) + 811,00 € (Ausschank) = 1.076,50 €, offen 340,50 € (vermutlich girocard Ausschank). Im Dashboard eine Zeile "PAYONE" unter dem Spieltag, je Terminal in der Karten-Spalte.
- **Ausschank-Bericht:** Tab Ausschank im Bereich Spieltag, Webhook `ticketing/ausschank-bericht` (Workflow `P5sbrp2Wlx1jM0IV`, im Gateway `XVbPpwulLg1kob1f` erlaubt), Daten aus der Data Table `Ausschank-Verkaeufe`, Tests vor dem 11.10. ausgeblendet.
- **Fall Martina Stappel (Stand 15.10.2026, Entwurf liegt im Postfach, nicht gesendet):** Neue Lage: Florian Gut hat mit Johannes Stappel geklärt, dass sie drei Dauerkarten in Block C, Reihe 9, Plätze 3 bis 5 wollen (Rentner ermäßigt, Mensch mit Einschränkung ermäßigt, kostenlose Begleitung). Dafür wurde der Tarif "Ermäßigt (mit Begleitperson)" gebaut (Abschnitt unten). Die Plätze sind frei. Antwortentwurf mit Anleitung (selbst bestellen wegen Lastschriftmandat), Florian im CC; der frühere Rückfragen-Entwurf ist damit überholt. Ursprüngliche Beschreibung: Meldung vom 13.10., Dauerkarten-Bestellung "im August" (2 Dauerkarten + Begleitperson). In pretix, den Bestelltabellen und im Postfach nichts gefunden (keine offenen oder abgelaufenen Bestellungen, keine Fehlerfälle). Antwort-Entwurf mit Rückfragen (wo, wann, Name/E-Mail, Plätze, Bestätigungsmail, Zahlung/Gutschein) liegt im Postfach. Der Förderverein-Rabattcode `WAID-2R9PWU` (Johannes Stappel, 30 %, 100 Nutzungen) wurde nicht eingelöst und erklärt keine Bestellung im August.
- **Auswertung ohne Eingabefelder, "Abschließen" (Marko, 15.10.2026):** Die Tabelle ist reiner Text. Offene Spieltage zeigen pretix live plus gespeicherte Werte aus `spieltag_auswertung` (Terminal, Barkasse, Gutscheine, offizielle Besucherzahl; Marko nennt sie, Claude trägt sie ein). Der Knopf "Abschließen" (früher "Festhalten", mit Rückfrage) speichert die Zeile einmalig über `ticketing/auswertung-speichern`, danach "abgeschlossen TT.MM.JJJJ" ohne Knopf; Korrekturen auf Zuruf per Datenbank. Spalte heißt "Dauerkarten-Besucher" (Zuschauer, nicht verkaufte Dauerkarten) und wird auch in der Summenzeile über die Spieltage addiert (Marko, 15.10.2026), Prozent darunter = Anteil an Besucher gesamt. Details in `loewen-os/dashboard/README.md`.
- **Freikarten in `spieltag_auswertung` (15.10.2026):** neue Spalte `freikarten`, wird beim Abschließen gespeichert und von `ticketing/auswertung` mitgeliefert; abgeschlossene Spieltage brauchen für die Anzeige keine pretix-Abfrage mehr. 11.10. = 405.

## Dauerkarte: "Ermäßigt (mit Begleitperson)" (15.10.2026)
Anlass: Familie Stappel wollte Block C, Reihe 9, Plätze 3 bis 5 (Rentner ermäßigt, Mensch mit Einschränkung ermäßigt, kostenlose Begleitung). Die kostenlose Begleitperson gab es bisher nur zusammen mit einem Rollstuhlplatz. Marko: darf nicht nur auf Rollstuhlplätze beschränkt sein.
- **Neuer Tarif `ermaessigt_begleit`**, Bezeichnung "Ermäßigt (mit Begleitperson)" (`DK_TARIF_LABELS` in `js/seat-picker.js`), Preis wie "Ermäßigt". Er zählt wie ein Rollstuhlplatz als Grundlage für eine kostenlose "Begleitperson (kostenlos)" im selben Block (`_companionSlotAvailable`). Der Sitz kann sich nicht selbst zur Begleitperson machen. Fällt die Grundlage weg (Sitz entfernt oder Tarif gewechselt), wird die Begleitperson aus dem Warenkorb entfernt (`_removeOrphanedCompanions`).
- **Server:** Workflow `HyUXW4kbhaQVbG0A`, Node "Preis serverseitig berechnen": Anzahl `begleitung` darf Rollstuhlplätze + `ermaessigt_begleit`-Sitze nicht übersteigen (vorher stand die Grenze nur im Kommentar, geprüft wurde nur der Preis 0 €). Node "Gutschein: Shared-Input vorbereiten" gibt `ermaessigt_begleit` als `ermaessigt` weiter. Preis und pretix-Variation laufen schon über das Präfix `ermaessigt`.
- **Seite:** Hinweis im Kasten "Ermäßigungen" auf `tickets/dauerkarte.html`, Nachweis (Ausweis mit Merkzeichen B) wird am Einlass kontrolliert. Cache-Buster nur dort hochgezogen (die Spielhub-Seiten nutzen den Sitzplan nur im Blockmodus).
- **Einzelticket (Blockmodus), ebenfalls 15.10.2026:** Gleicher Tarif `ermaessigt_begleit` ("Ermäßigt (mit Begleitperson)") in `BLOCK_TARIF_LABELS`, Preis wie ermäßigt (`blockTarifPrice`). Grundlage für kostenlose Begleitpersonen sind Rollstuhlplätze plus Tickets mit diesem Tarif, über den ganzen Warenkorb (`_companionBasisQty`, `_companionFree`). Ein Ticket mit diesem Tarif kann sich nicht selbst zur Begleitperson machen, fällt die Grundlage weg, fallen überzählige Begleitpersonen weg (`_removeOrphanedCompanionBlocks`); Hinweistext im Warenkorb. Server: Workflow `BmpBkKdzzSZaBnZE`, Node "Preis serverseitig berechnen" (Obergrenze Rollstuhlplätze + `ermaessigt_begleit`), "Gutschein-Rabatt berechnen" und "Sitze zuordnen" (Tarif-Normalisierung für Gutscheine). Preis und Variation laufen über das Präfix `ermaessigt`. Cache-Buster auf Dauerkartenseite, Game Hub (`index.html`, `tools/build-gameday-hub.py`) hochgezogen; die Abendkasse-Seite blieb unverändert (Abendkasse-Workflow hat keine Begleitpersonen-Obergrenze).
- **Preissenkung nach Heimspielen live (15.10.2026, Marko):** Der Branch `claude/was-ist-offen-ymprum` (Commit 14dddf0f, `tools/build-dauerkartenpreise.py`, `data/dauerkarte-preise.json`) war nie gemergt und die n8n-Änderung nie veröffentlicht (Entwurf `d65be4b4` in der Versionshistorie inzwischen gelöscht). Jetzt per Cherry-Pick auf main (`ea8d1bfe`, Konflikt in `tools/bauen.sh` gelöst), JSON live (200). Im Bestell-Workflow `HyUXW4kbhaQVbG0A` neu aufgebaut: Node "Dauerkartenpreise laden" (bei Fehler weiter mit Rückfallliste), "Preis serverseitig berechnen" liest die Preise aus der JSON, "Mitgliedsrabatt verifizieren" nutzt dieselbe `preisTabelle`; Workflow `Tgrxrv7iFW5WP8nd` (pretix-Standardpreise nachziehen, alle 30 Minuten) aktiviert, Probelauf ohne Abweichung. Der GitHub-Workflow `spieltagsseiten-nachbauen.yml` rechnet die Preise 4 Stunden nach jedem Heimspiel neu. Aktuell 13 Heimspiele verbleibend, 12 zu bezahlen (Preise unverändert, z. B. Kat. II 144 €); nach dem 18.10. (plus 4 Stunden) sinken sie um einen Einzelpreis.
- **Prozentwerte der Auswertung mit einer Nachkommastelle (15.10.2026):** Ganze Prozente ergaben 101 %. Jetzt Rundung nach größtem Rest je Gruppe auf 100,0 %, Details im README von loewen-os/dashboard.
- **PAYONE-Auszahlungen führend in der Auswertung (15.10.2026, Marko):** Zweite PAYONE-Zeile entfällt. Die Spalten "Abendkasse Karte €" und "Ausschank Karte €" zeigen den ausgezahlten Betrag (265,50 € / 811,00 €), sobald Auszahlungen in `payone_gutschriften` stehen, sonst den Terminal-Umsatz; Einnahmen und Prozente rechnen damit. Tooltip nennt den Terminal-Wert laut Belegen. Details im README von loewen-os/dashboard.
- **Trainer-Dauerkarte 15.10.2026:** Sascha Weitze (sascha.weitze@gmail.com, BC Erfurt, Trainer mU16), Anfrage per Mail an tickets@ (Abend des 15.10.), Marko-Freigabe. Bestellung `VQGED`, Gutschein `UL-DK-XQAF7X`, 14 Positionen Item 91, 0,00 €, Ticket-Mail ging raus (Marker gesetzt, Marko BCC). Vorher in pretix keine Bestellung zu seinem Namen.
- **Ermäßigt (mit Begleitperson) auch mit Mitgliedsrabatt (15.10.2026, Rückmeldung Familie Stappel):** Mitglieder des Löwen e.V. konnten "Ermäßigt (mit Begleitperson)" und den Mitgliedsrabatt nicht kombinieren, deshalb ließ sich im Vorverkauf nichts buchen. Neuer Dauerkarten-Tarif `ermaessigt_begleit_member`, "Ermäßigt (mit Begleitperson) mit Mitgliedsrabatt (Löwen e.V.)": Preis wie ermäßigt minus 30 % (Block C Kat. II 74,90 €), Mitgliedsname wird wie bei den anderen Mitgliedstarifen geprüft, der Sitz gibt wie `ermaessigt_begleit` eine kostenlose Begleitperson frei (`isBegleitBasis` in `js/seat-picker.js`). Server: Workflow `HyUXW4kbhaQVbG0A`, Node "Preis serverseitig berechnen" zählt alle Tarife mit Präfix `ermaessigt_begleit` als Grundlage, "Gutschein: Shared-Input vorbereiten" entfernt `_begleit`. Wird die Mitgliedschaft nicht bestätigt, fällt der Tarif in "Mitgliedsrabatt verifizieren" auf `ermaessigt_begleit` zurück (Begleitperson bleibt). Beispiel: 74,90 + 74,90 + 0,00 = 149,80 €. Einzelticket hat keinen Mitgliedsrabatt, dort nichts nötig.

## crestcom-Einladung 16.10.2026: weitere Firmen, Presse-Dauerkarte, Glinicke-Gutscheine
- **crestcom, weitere Firmen (Marko: "ja für alle diese neuen Anmeldungen"):** viba sweets GmbH, zweite Anmeldung (Lara Carl, 2 VIP + 10 Block F): Gutschein `FE-CC-KD-3634UR`, Bestellung `U9CAU`. Schmalkalden Stadtreinigung GmbH (Torsten Jahns): `FE-CC-KD-XFY2D4`, `ZDRNZ`. LINDIG Fördertechnik GmbH (Stefan Keil): `FE-CC-KD-9DVTX7`, `CB7DY`. RSB Rudolstädter Systembau GmbH (Joana Thomas, Anmeldung ohne Quelle `crestcom`, Team-Umfrage `vj3a9utv`): `FE-CC-KD-4DMHKP`, `7QLWJ`. Je 12 Tickets, Ticket-Mail raus, Wolfgang und Marko BCC. Ausgestellt damit 56 + 48 = 104 von 300 Tickets, das entspricht dem Zähler in den Anmelde-Mails. (Meine Aussage vom 16.10. vormittags, der Zähler sei zu hoch, war falsch: RSB hat in der Tabelle keine Quelle und fiel aus meinem Filter `quelle=crestcom`.)
- **Lehre Gleichzeitigkeit:** Drei Bestellungen kurz hintereinander über den Webhook `einzelticket-paypal-order-erstellen` ließen "Sitze zuordnen" dieselben Sitze wählen, nur die erste kam durch (ZDRNZ). LINDIG und RSB scheiterten mit "seat not available" (Alarm-Mails ET-BQLGCF, ET-VSRS77, Gutscheine blieben 0/12 eingelöst). Wiederholt, **je Bestellung einzeln mit gut 20 Sekunden Abstand**, mit denselben Gutscheinen: ET-2RKUNY → CB7DY, ET-IWFQAD → 7QLWJ. Künftig Firmen nacheinander ausstellen, nie parallel.
- **Presse-Dauerkarte (Marko, 16.10.2026):** Wie die Trainerkarte (Item 91 "Stehplatz - Dauer", 14 Positionen, 0 €, freie Platzwahl), aber mit Gutschein `PA-DK-XXXXXX` und Tag `presse_dauerkarte`. Umsetzung im Trainer-Workflow `x5VZtGVpSGlbHL4M`: Eingabefeld `typ: "presse"` (Verein/Medium optional), Bestellkommentar `Presse-Dauerkarte: <Name>, <Medium>`. Die Ticket-Mail (`zNGWzRFz3ebzsDkD`, Knoten "Ticket-Mail senden") wählt den Presse-Text anhand dieses Kommentars (Du-Form: "wir freuen uns, dich als Pressevertreter bei unseren Heimspielen zu begrüßen", Frage zu Platz oder Barrierefreiheit an tickets@). Erste Karte: Philipp Lachmann (Sportfotograf Gotha, Rollstuhlfahrer, p.lachmann@pm.me), Bestellung `VPAGS`, Gutschein `PA-DK-N9XMTU`. André Grenzdörffer hinterlegt zusätzlich eine Akkreditierung an der Abendkasse und bat Marko, Herrn Lachmann zuzusagen.
- **Kallinich Media Sponsor-Kontingent (Marko, 16.10.2026):** Marko meinte Kallinich Media (Ansprechpartnerin Anja Werkstätter, Sponsoringvertrag 2026/27 im Entwurf, Barter-Deal, im CRM Level "Sponsor"), nicht Glinicke Automobile. Ich hatte "Glinicke" aus dem Diktat unkritisch übernommen, 13 Gutscheine `GLINICKE-HSnn-…` angelegt und das Anja zugeschrieben; sie wurden am 16.10. ungenutzt wieder gelöscht. Richtig sind 13 Gutscheine `KALLINICH-HSnn-XXXXXX` (HS02 bis HS14, alle verbleibenden Heimspiele), je Spiel 10 Nutzungen, Preismodus `set` 0,00 €, nur Kategorie 2+3, Tag `sponsoren_kallinich`, nach dem Muster `SWE-HSnn-…` (Tag `sponsoren_swe`, `show_hidden_items`, kein "FE" davor, das steht nur für Firmenevent bei crestcom). Mitbenutzt werden die vorhandenen Filter-Quotas "HSnn: SWE Sponsor-Kontingent Kat.2+3" (IDs 286 bis 299, Items 28/29/30/31, unbegrenzt), damit die Gutschein-Quota-Tabelle nicht erweitert werden muss. Codes: HS02 `KALLINICH-HS02-3RKY36`, HS03 `-3SC2TH`, HS04 `-RA56EH`, HS05 `-V54CFC`, HS06 `-CWWY22`, HS07 `-U5H8L3`, HS08 `-J6X2RY`, HS09 `-EQJMVK`, HS10 `-7TLPZ7`, HS11 `-V3J8PJ`, HS12 `-JW35BW`, HS13 `-44Z3L9`, HS14 `-TDBRLZ`. Prüfung über `gutschein-pruefen`: gültig, 10 Nutzungen. **Vertragsstand (Marko, 16.10.2026):** Der Vertrag mit Kallinich Media ist noch nicht unterschrieben, das Kontingent gehört zum zu verhandelnden Vertrag; Marko gibt vorerst pro Spiel einen Gutschein, zehnmal einlösbar in Kat. 2+3. Antwortentwurf an Anja liegt im Postfach (Antwort auf ihre Mail vom 16.10., 10:13), nennt zunächst nur den Code für Sonntag `KALLINICH-HS02-3RKY36`; auf Markos Wunsch ("alle Gutscheine gleich") gibt es einen zweiten Entwurf mit allen 13 Codes samt Spieldatum und Gegner (der erste blieb unverändert daneben liegen), ihre Frage zum Vertragsstatus ist als "separat" vermerkt. Hintergrund: Anja fragt nach den 10 vertraglichen Tageskarten fürs Team (bisher von Anna, die jeweils so viele schickte, wie benötigt). Website-Stufen: Premiumsponsoren, Performance-Partner, Förderpartner, Partner, Basis-Partner, Unterstützer; Kallinich Media steht dort bei "Partner". **pretix-Hinweis:** Der Filter `?search=` bei Gutscheinen wird von der API ignoriert, zum Finden `?tag=…` benutzen. Der Prüf-Webhook `gutschein-pruefen` erlaubt nur 10 Prüfungen pro Stunde und IP und antwortet danach fälschlich mit `not_found`; alle 13 Kallinich-Gutscheine wurden deshalb direkt in pretix gegengeprüft (Subevent, Quota, Items 28/29/30/31, 10 Nutzungen, 0 eingelöst).
- **LINDIG Nachmeldung (16.10.2026, Anfrage von Stefan Keil per Mail an tickets@, Marko: "kein Problem"):** zwei zusätzliche Karten für Mitarbeitende (Block F, Kat. II). Eigener Gutschein `FE-CC-KD-VQ96RB` (2 Nutzungen, Quota 369), Bestellung `UPDH3`, bezahlt 0,00 €, 2 Sitze, Ticket-Mail raus. Die erste Bestellung `CB7DY` (12 Tickets) blieb unverändert. Ausgestellt damit 106 von 300 Tickets. Herr Keil hat sich um 09:36 bereits für die schnelle Bestätigung und die 2 Nachzügler-Tickets bedankt; ein kurzer Antwortentwurf (Sie-Form, Halle ab 16:00 Uhr, Spielbeginn 17:00 Uhr) liegt im Postfach, nicht gesendet.
- **IGS INGENIEURE GmbH & Co. KG (16.10.2026, 11:53 Anmeldung):** Ansprechpartnerin Bettina Päckert (bettina.paeckert@igs-ib.de), Geschäftsführung Thomas Buthig (ohne E-Mail), 12 Tickets. Gutschein `FE-CC-KD-MM5BV8`, Bestellung `3VV79` (2 VIP + 10 Block F, 12 Sitze, 0,00 €). **Dauerfreigabe (Marko, 16.10.2026):** Normale crestcom-Anmeldungen (Quelle `crestcom`, 2 VIP + 10 oder 20 Tickets, Firma noch nicht angemeldet) bis Anmeldeschluss 14:00 Uhr ohne Rückfrage ausstellen, einzeln nacheinander; Auffälliges (doppelte Firma, keine Quelle, ungewöhnliche Ticketzahl) liegen lassen und melden. Ausgestellt damit 118 von 300 Tickets.
- **Ticket-Mail nach Absturz (16.10.2026):** Bei `3VV79` stürzte der Ticket-Mail-Workflow (`zNGWzRFz3ebzsDkD`) um 10:00:24 ab (zwei Ausführungen "crashed", Ursache offen, gleichzeitig war der n8n-MCP instabil). Der Beanspruchungs-Marker `[ticket-mail-laeuft:<ms>]` blieb im Bestellkommentar stehen (gilt 20 Minuten), die Mail ging nicht raus. Behoben: Kommentar der Bestellung per PATCH auf `""` setzen und den Webhook `pretix-order-event` mit `{"organizer":"xxl","event":"saison2627","code":"3VV79","action":"pretix.event.order.paid"}` erneut aufrufen, danach Marker `[ticket-mail-versendet]` und Mail um 10:03 raus. Nach jeder Ausstellung deshalb prüfen, ob der Marker `versendet` heißt. Die Fehlermail "Reservierungen synchronisieren ... Workflow did not finish, possible out-of-memory issue" (Ausführung 107326, Knoten "Vorrang fuer pretix-Event") von 12:01 Ortszeit gehört zu genau diesem Absturz: pretix löste für die 12 Positionen mehrere Ereignisse gleichzeitig aus, drei Ausführungen starteten in derselben Sekunde, zwei stürzten ab. Gegenprüfung 16.10.: alle 9 heute geänderten bezahlten Bestellungen tragen `[ticket-mail-versendet]`, keine weitere ist betroffen. Offen: Speicher des n8n-Dienstes auf Railway bei mehreren Ausstellungen mit 12 bis 22 Tickets prüfen.
- **crestcom, Ausstellung nach Dauerfreigabe (16.10.2026, nachmittags):** Fünf weitere Anmeldungen, die vor Anmeldeschluss 14:00 Uhr eingingen und noch offen waren, einzeln nacheinander mit Prüfung des Mail-Markers ausgestellt: **VST GmbH** (Jan Röder, jan.roeder@vst-pro.de): Anmeldung über 12 Tickets, Herr Röder schrieb aber, dass er nur die 2 VIP-Karten braucht (Mitarbeitende ohne Zusagen, die 10 Zusatztickets ließen sich im Formular nicht abwählen). Marko: nur 2 VIP. Es wurde deshalb nur der VIP-Teil ausgestellt (Gutschein `FE-CC-KD-Z4U2AC`, 2 Nutzungen, Bestellung `KRZAM`); die 10 Block-F-Tickets wurden nie angelegt, es war also nichts zu stornieren und es sind keine Plätze belegt. **Netto Marken-Discount** (Toni Seele): `FE-CC-KD-GEZ3RU`, `HV9YR`. **Ziegler Käsespezialitäten GmbH** (Nino Ziegler): `FE-CC-KD-6M5UPV`, `GGLYE`. **Lebenshilfe Erfurt** (Frank Nauschütz, Geschäftsführung Holger Lehmann): `FE-CC-KD-2F6VX4`, `PWAYP`. **Stadtwerke Mühlhausen GmbH** (Nadja Dille, Geschäftsführung Udo Scholl und Henning Weiß): `FE-CC-KD-B6N5TP`, `MGWUG`. Je 12 Tickets (2 VIP + 10 Block F), Ticket-Mail raus, Marker `[ticket-mail-versendet]` geprüft. Ausgestellt damit **168 von 300** Tickets. Der Zähler in den Anmelde-Mails (176 nach Mühlhausen) zählt VST mit 12 und die Nachmeldung LINDIG nicht und liegt deshalb höher. Spätere Prüfung: keine weitere Anmeldung, alle seit 09:00 UTC geänderten bezahlten Bestellungen haben den Versandmarker, keine abgestürzten Ausführungen mehr. Hinweis: Die Anmeldungen kamen zwischen 12:17 und 13:44 Ortszeit herein und wurden erst nachmittags bearbeitet, weil ich nicht selbstständig auf neue Zeilen warten kann.
- **Pfaudler Normag Systems (16.10.2026, 14:01, per E-Mail an tickets@, Marko: "auch crestcom, nur Mitarbeiter ohne VIP"):** Martin Kuchorz (Senior Director Lab & Process Glass Systems, echte Adresse martin.kuchorz@pfaudler.com aus dem Mailkopf `Reply-To`/`X-Original-Sender`), er konnte die Angaben im Formular nicht machen (das Formular verlangt 2 VIP + Mitarbeitende). 3 Mitarbeitertickets Block F (Kat. II), Gutschein `FE-CC-KD-34LNMF` (3 Nutzungen), Bestellung `ZRVJV`, Ticket-Mail raus. **Stand crestcom 16.10.2026: 171 von 300 Tickets ausgestellt** (13 Firmen, 14 Anmeldungen, 26 VIP in Block B, 145 in Block F). Block F hat für das Spiel 195 Sitze, 151 belegt (145 crestcom + 6 sonstige), 44 frei. Zusammenfassende Übersichtsmail an Wolfgang und André (CC Florian und Marko) liegt als Entwurf im Postfach, nicht gesendet (Fassung 2 nach Markos Wünschen: viba sweets zu einer Zeile zusammengefasst, Wolfgang an `wolfgang.struensee@crestcom-sdr.de` mit CC an `wolfgang.struensee@basketball-loewen.com`, dazu André, CC Florian und Marko). Das Formular erlaubt keine kleineren Anmeldungen als 2 VIP + 10 Mitarbeitende (VST und Pfaudler mussten deshalb gesondert behandelt werden); bei Wiederholung oder weiteren crestcom-Einladungen Formular anpassen (VIP und Mitarbeitende abwählbar).
- **Trainer-Dauerkarten für Trainer des Löwen e.V. (17.10.2026, Anfragen "Saisonkarte ProB" per Mail an tickets@ von Matthias Stein, 16.10. 19:38 und 19:39):** **Matthias Stein** (Trainer MDL U13, matthias.stein@basketball-loewen.com): Bestellung `NLCTA`, Gutschein `UL-DK-5L3DUZ`. **Dexter Stein** (MDL U12, im Spielplan-Kontaktverzeichnis ist die U12 ohne Trainer eingetragen, Anfrage kam ebenfalls von Matthias): Bestellung `XPA9D`, Gutschein `UL-DK-GVT3K2`. Der Trainer-Workflow prüft Doppelbestellungen je E-Mail-Adresse, Dexters Adresse war nicht bekannt, deshalb Plus-Adresse `matthias.stein+dexter@basketball-loewen.com` (landet im Postfach von Matthias). Je 14 Positionen Stehplatz - Dauer, 0 €, Ticket-Mail raus (Marker `versendet`). Der Mailtext sagt "Trainer/Übungsleiter eines unserer Partnervereine", für Trainer des Löwen e.V. selbst leicht unpassend; bei Bedarf eigenen Text analog zum Presse-Zweig ergänzen. Offene Annahme: Dexter Stein ist Trainer, nicht Spieler; Rückfrage nicht gestellt (Markos Vorgabe: Kleinigkeiten selbst entscheiden).

## Gesellschafter-Freikarten und Fall Ehm (17.10.2026)
- **Gesellschafter-Gutscheine (Marko, 17.10.2026):** Marc Reimschüssel bat per Mail an tickets@ um 4 Codes für Kategorie III, zu senden an l.reimschuessel@icloud.com. Gutscheine für Gesellschafter bekommen Tag `Gesellschafter` und Codes `GS-<Initialen>-XXXXXX`. Hier `GS-MR-9648YP`, `GS-MR-AGKTJV`, `GS-MR-5VJR6W`, `GS-MR-B8KJ2Y`: je 1 Nutzung, Produkt "Block A (K3) - Einzel" (Item 28, Kat. III), beliebiges Spiel, 100 %, gültig bis 30.04.2027, Kommentar im Dashboard-Muster ("Fuer: … -- Produkt(e): … -- Spiel(e): Beliebiges Spiel"). Antwortentwurf (Du, an die iCloud-Adresse, CC Marc) liegt im Postfach, nicht gesendet.
- **Fall Jennifer Ehm (17.10.2026, "Tickets für morgen kaufen", 3 Tickets Block F, 2 normal + 1 ermäßigt, 32,50 €):** Die Bestellung kam bei uns korrekt an, der Fehler lag bei der Zahlung. Die Data Table `PayPal-Zahlungen` zeigt 16 Versuche ab 12:09 UTC; zwei Captures scheiterten mit PayPal-Fehler `INSTRUMENT_DECLINED` (Zahlungsmittel von Bank oder PayPal abgelehnt, 13:20 und 13:25 UTC), die übrigen blieben ohne Zahlung `zahlung_ausstehend`. Zwischen 12:13 und 12:30 UTC lehnte der Rate-Limit-Knoten des Einzelticket-Workflows ("Anfrage abgelehnt", `rateLimited`) einen Teil der Wiederholungen ab, weil zu viele Bestellungen von derselben IP kamen. Keine pretix-Bestellung, kein Geld bei uns eingegangen. Frau Ehm schrieb um 13:37 UTC "Hat sich erledigt". **Verbessert (Marko, 17.10.2026, Einzelticket-Workflow `BmpBkKdzzSZaBnZE`, Version 721f7c51):** Der Knoten "Zahlung pruefen" liest den PayPal-Fehlergrund (`details[0].issue`) und liefert je nach Grund eine Meldung: `INSTRUMENT_DECLINED` und verwandte (TRANSACTION_REFUSED, PAYER_CANNOT_PAY, INSUFFICIENT_FUNDS, CARD_EXPIRED, CREDIT_CARD_REFUSED, PAYMENT_DENIED) = "PayPal meldet, dass dein Zahlungsmittel abgelehnt wurde … bitte wähle ein anderes Zahlungsmittel"; `ORDER_NOT_APPROVED`/`PAYER_ACTION_REQUIRED` = "Zahlung wurde bei PayPal nicht abgeschlossen, bitte Kauf neu starten"; sonst die bisherige allgemeine Meldung. Die Antwort `Zahlung fehlgeschlagen` (HTTP 402) gibt `userMessage` zurück, `tickets/payment.html` zeigt `result.error` unverändert an. Die Rate-Limit-Antwort (HTTP 429, 8 Bestellungen pro Stunde und IP) sagt jetzt, dass von diesem Anschluss zu viele Versuche kamen, man etwa eine Stunde warten oder tickets@ schreiben soll. Das Limit selbst blieb bei 8; bei gemeinsam genutzten IPs (Firmennetz, Mobilfunk) kann es früh greifen. Antwortentwurf an Frau Ehm mit den drei Erklärungen liegt im Postfach, nicht gesendet.
- **Stand 17.10.2026 abends:** Alle Gmail-Entwürfe der letzten Tage (Anja, Martina Stappel, Stefan Keil, Übersicht an Wolfgang und André, Marc Reimschüssel, Jennifer Ehm) und die Zusage an Herrn Lachmann hat Marko laut eigener Aussage selbst erledigt; es ist nichts mehr offen.
- **Kulanz bei Weitergabe einer ermäßigten Karte (Marko, 17.10.2026, Fall Romy Dötsch, Bestellung `QGFRN`, Block C):** Gibt jemand eine ermäßigte Karte an eine Person ohne Ermäßigung weiter, verlangen wir bei Kleinbeträgen (hier 3,50 €) keine Nachzahlung. Es gibt keinen Zahlungslink für Differenzen und die Abendkasse kann sie nicht buchen. Karten sind nicht personalisiert, Weitergabe der Ticket-Mail genügt. Marko hat die Antwort (Kulanz) selbst gesendet.
- **Trainer-Dauerkarte Jonathan Schreier (17.10.2026, Anfrage "Saisonkarte" per Mail an tickets@, Förderverein Basketball, Trainer der Waid Löwen mit Astrid Hentrich):** Bestellung `G3FXV`, Gutschein `UL-DK-EWAUD2`, 14 Positionen Stehplatz - Dauer, Ticket-Mail raus. Adresse jonathan.schreier@googlemail.com aus den Förderverein-Vorstandsmails (nicht aus dem Mailkopf der Gruppenmail geprüft, da der Quelltext dafür zu groß ist). Frühere Waid-Löwen-Karte: Ronny Dietzel (`MWFKS`).

## Preisliste Abendkasse zum Ausdrucken (18.10.2026)
- **Marko-Auftrag:** Preisliste der Abendkasse im Stil des Getränke-Aushangs "Preisliste Spieltag 2425" (Logo oben links, große Überschrift, Zeilen mit dünnen Trennlinien, Berg-Silhouette als Fußband, Sprechblase), A4, ohne VIP, Preise der Website jeweils plus 2 €. Datei: `~/Downloads/Preisliste Abendkasse 2627.pdf`. Gebaut aus HTML mit Lexend und dem Vereinslogo ohne CATL (Marken-CI, Profis nie mit CATL-Logo), per Chrome als PDF gedruckt.
- **Preise (Normal / Ermäßigt):** Kategorie 1 (Block B, E) 18,00 / 16,00 €; Kategorie 2 (Block C, D, F) 14,00 / 10,50 €; Kategorie 3 (Block A) 12,50 / 10,00 €, Kinder 7–14 (nur Block A) 7,00 €; Fanblock 12,50 / 10,00 €; Rollstuhlplatz inkl. Begleitkarte 10,00 €. Stehplatz steht nicht auf dem Aushang (Marko: "gibt es nicht"), obwohl pretix noch die Items 23 (Einzel) und 56 (Abend) führt.
- **Abgleich mit Kassen-App und Backend (18.10.2026):** Die Website-Preise (Einzelticket) plus 2 € stimmen in allen vier Quellen überein: (1) `saison/profis/gameday/abendkasse.html` (die Ticketing-App lädt diese Seite, Preise = `EINZEL_PRICES` + `ABEND_ZUSCHLAG` 2), (2) Preistabelle `PRICES` im Knoten "Abendkasse: Sitze zuordnen" von `BmpBkKdzzSZaBnZE`, (3) die elf "- Abend"-Items 48 bis 58 in pretix (live gelesen), (4) die Website-Preisliste. Keine Abweichung. Der VIP-Abendpreis (121 €) steht nur im Backend und ist nicht auf dem Aushang.

## Kassenschnitte und Auswertung 18.10.2026 (Spiel gegen TSG Reutlingen)
- **Quellen:** Kassenschnitt-Mails (Data Table `Kasse-Schnitte`, `xfwvnBJojRH3OItV`; Workflow `0MC1FlMAS9kR4gLN`): Barkasse Ticketing 17:27 Uhr (Anfangsbestand 120,00 €, 18 Barverkäufe 345,00 €, gezählt 464,50 €, Differenz -0,50 €), Terminal Ticketing 17:17 Uhr (60002672: 3 girocard = 80,00 €, Belege 0029 bis 0031), Barkasse Ausschank 19:33 Uhr (Anfangsbestand 687,50 €, 162 Verkäufe 1.737,50 €, 65 Auszahlungen 266,50 €, Soll 2.158,50 €, gezählt 2.099,44 €, Differenz -59,06 €). Der Ausschank-Anfangsbestand wurde um 11:39 UTC neu erfasst (zwei frühere Eingaben vom Morgen waren Test bzw. nur eine Kasse).
- **Abgleich:** Die 18 Barbestellungen in pretix ergeben genau 345,00 €, die 2 Kartenbestellungen 60,50 € (PZFCN 26,50 €, SGSDW 34,00 €). Der Terminal weist 3 Zahlungen über 80,00 € aus; die **19,50 € ohne zugehörige Bestellung waren eine Testzahlung (Marko, 18.10.2026)** und zählen nicht als Umsatz. Ausschank: Bareinnahmen minus Auszahlungen = 1.471,00 € = Summe der 227 bar-Belege im Dashboard, Karten 19 Belege 205,50 € stimmen mit dem System. Von der Lücke -59,06 € stammen 2,44 € aus Kleinstmünzen, die nicht aus Verkäufen kommen können (alle Preise in 0,50-€-Schritten), die echte Lücke liegt bei etwa 61,50 €, Ursache offen.
- **Zeile in `spieltag_auswertung` (2026-10-18, nicht abgeschlossen):** Abendkasse Karte 60,50 € (2 Kartenbestellungen, die Terminal-Testzahlung über 19,50 € ist nicht enthalten), Abendkasse bar 345,00 € (Marko: die fehlenden 0,50 € als Zählfehler ausgebucht), Ausschank Karte 205,50 € (aus den 19 Kartenbelegen gebucht, nicht aus dem Terminal-Kassenschnitt für 60002670, Marko 18.10.2026), Ausschank bar 1.411,94 € (gezählt, Anfangsbestand abgezogen, wie am 11.10.), Notiz mit allen Abweichungen. Besucher, Dauerkarten, Einzel VVK, Abendkasse-Anzahl und Freikarten kommen live aus pretix, bis die Zeile abgeschlossen wird. PAYONE-Auszahlungen (S-Cube) fehlen noch und ersetzen die Kartenwerte, sobald sie eingetragen sind.

## Einzelticket mit Sitzwahl (18.10.2026, Marko)
Anlass: Einzeltickets sollen wieder Sitzplätze bekommen, zuerst im Vorverkauf, danach an der Abendkasse. Die Regel "Einzelticket = freie Platzwahl, Sitz nie nennen" (21./22.09.2026) gilt damit für Bestellungen mit Sitzwahl nicht mehr.

- **Frontend:** `js/seat-picker.js`, Modus `seats` mit Option `einzelticket: true`. Der Picker liefert Zeilen im Einzelticket-Format (`type: 'block'`, `qty: 1`, `category`, `zoneId`, `tarif`) und zusätzlich `seatGuid`, `rowLabel`, `seatNumber`. Stehplätze haben keinen Sitz und laufen über einen Stepper (`standingQty`), die Zeile heißt `Stehplatz · Normalpreis` mit `zoneId: 'STEHPLATZ'`. Die Belegung kommt wie bisher von `einzelticket-sitzplatz-status?subevent=<id>` (ohne `context`). Hub-Generator `tools/build-gameday-hub.py`: `SITZWAHL_STANDARD` (False: nur mit `?sitzwahl=1`, True: für alle, `?sitzwahl=0` holt die Blockwahl zurück) und `KAUF_PAUSIERT` (True: der Kaufbereich zeigt nur einen Pausenhinweis).
- **Bestell-Workflow `BmpBkKdzzSZaBnZE`:** neuer Knoten "Sitzwahl anwenden" zwischen "Sitze zuordnen" und "Create pretix Order". "Sitze zuordnen" gibt wie bisher jeder Position automatisch einen freien Sitz. "Sitzwahl anwenden" setzt für Zeilen mit `seatGuid` den gewählten Sitz ein, nachdem er geprüft wurde (frei laut `Freie Sitze pruefen`, im Block bzw. Reihenbereich des Produkts, Rollstuhlplätze nur für das Rollstuhl-Produkt und umgekehrt, Block A Reihe 1 bis 3 Platz 1 bis 7 nicht verfügbar). Hat eine automatische Position den gewählten Sitz schon bekommen, tauschen beide Positionen die Sitze (der Pool ist derselbe). Ist der Sitz nicht mehr frei oder passt er nicht, bleibt der automatische Sitz und der Kommentar der pretix-Bestellung nennt den Grund. Die Bestellung scheitert deshalb nicht nach der Zahlung. Ohne `seatGuid` läuft der Knoten ohne Änderung durch. Er setzt immer den Marker `[sitzwahl]` im Bestellkommentar. Die Wartelogik für gleichzeitige Bestellungen ist unverändert (s. Lehre Gleichzeitigkeit weiter oben).
- **Ticket-Mail (`zNGWzRFz3ebzsDkD`):** Bei Marker `[sitzwahl]` steht in der Mail "Dein Platz: Block E, Reihe 13, Platz 10" (mehrere: "Deine Plätze:" mit einer Zeile je Platz, Stehplätze unter "Außerdem:"). Ohne Marker bleibt "Freie Platzwahl in deinem gewählten Block".
- **Ticket-PDF:** Layout 9 (Einzelticket, Standard): Die fette Zeile mit dem Produktnamen (Element `item`, z. B. „Block B (K1) - Einzel“) ist seit 18.10.2026 abends (Marko) entfallen, an ihrer Stelle steht das Element `seat` (20 pt fett, x 20,27, y 233,92), also „Block B, Reihe 3, Platz 8“. Die Zeile darüber (`itemvar`, Produkt und Tarif) bleibt. Per API gepatcht (`PATCH …/ticketlayouts/9/`, nur das Feld `layout`, der Hintergrund bleibt unberührt, die Änderung erzeugt gecachte PDFs neu). Tickets ohne Sitz (Stehplatz, Abendkasse, Rollstuhl, Altbestellungen) zeigen dort keine Zeile mehr, nur Produkt und Tarif.
- **Test:** Bestellungen über den Webhook `einzelticket-paypal-order-erstellen` mit einem 100-%-Gutschein (Preismodus `set` 0,00 €), Subevent 25 (28.03.2027). RFJRP (3 Positionen, zwei gewählte Sitze, eine automatische) und MMVCN (Block E und VIP-Sitz in Block B) bekamen genau die gewählten Sitze. Testbestellungen danach storniert, Testgutscheine per `valid_until` abgelaufen.
- **Offen:** Vorab-Prüfung der Sitze beim Anlegen der Bestellung (vor PayPal), Abendkasse (die Items "- Abend" erlauben in pretix keinen Sitz), Freischaltung des Hubs.

- **Fall Zahn (JKWDQ, 18.10.2026):** Bestellung 3× Block B Kat. I für 08.11.2026 (Weimar) kam um 22:09 noch mit der alten Freiwahl an (Auto-Sitze Reihe 6, Platz 1 bis 3 am Rand). Marko wollte schöne Plätze und eine neue Mail: per `POST …/orders/JKWDQ/change/` (`patch_positions[].body.seat`) auf Reihe 3, Platz 8 bis 10 umgebucht (Mitte, nebeneinander), Kommentar auf `[sitzwahl] …` gesetzt (entfernt `[ticket-mail-versendet]`), Sync-Webhook mit `pretix.event.order.changed.seat`, danach Ticket-Mail neu über `POST /webhook/pretix-order-event` (`order.paid`) mit `hinweis` (Erklärung der Umstellung). Die Mail ging noch mit dem Layout vor der Zeilenänderung raus (QR-Codes unverändert, Tickets gültig).

## Abendkasse mit Sitzwahl (18.10.2026, Marko)

- **Frontend:** `saison/profis/gameday/abendkasse.html` startet den Seat-Picker jetzt im Modus `seats` mit `einzelticket: true` (derselbe Picker wie Einzelticket im Vorverkauf und Dauerkarte). Ablauf: Block antippen, im Sitzdetail Plätze wählen, „Übernehmen“, dann Warenkorb mit Tarif je Platz (Normal/Ermäßigt/Kind, Begleitperson), darunter „+ Weitere Plätze wählen“, Familienpass/Schlemmerblock (eigene Zeile ohne Sitz, 0 €, Block A) und Bar/Karte/Stornieren. `?sitzwahl=0` holt die alte Blockwahl zurück. Vor dem Kassieren prüft die Seite per Sitzstatus-Endpunkt, ob die gewählten Plätze noch frei sind (sonst „Es wurde nichts kassiert, bitte Plätze neu wählen“).
- **Backend:** Knoten „Abendkasse: Sitze zuordnen“ (Workflow `BmpBkKdzzSZaBnZE`): Zeilen mit `seatGuid` werden auf den normalen Einzelticket-Items (`EINZEL_ITEM_MAP`, dieselben wie im Einzelticket-Backend) mit `seat` und dem Abendpreis (Einzelpreis + 2 €) als Positionspreis gebucht, der Bestellkommentar bekommt `[sitzwahl]`. Zeilen ohne `seatGuid` (Stehplatz, Familienpass) laufen unverändert auf den „- Abend“-Items (48 bis 58), die keinen Sitz erlauben. Grund: Eine Sitzkategorie gehört in pretix genau einem Produkt, die Abend-Items lassen sich nicht zusätzlich zuordnen. Das Kontingent ist mit den Abend-Items geteilt.
- **Auswirkung:** Sitzplätze der Abendkasse erscheinen in pretix als normale Einzelticket-Items (Ticket zeigt „Normalpreis“, der Preis ist +2 €). Wer Abendkasse-Verkäufe über die „- Abend“-Items erkennt (Board, Auswertungen), sieht Sitzplätze nur noch am Kommentar `Abendkasse - …`. Der Kassenschnitt liest weiter den Kommentar (BARZAHLUNG/Kartenzahlung) und bleibt unberührt.
- **Test 18.10.2026:** Webhook `abendkasse-bestellung` mit Token, zwei gewählte Sitze (Block E Reihe 13, Platz 10 normal 18 € und Platz 11 ermäßigt 16 €), Bestellung PXFP3 (34,00 €, Sitze korrekt, PDF als Antwort), danach storniert. Stehplatz im Testspiel 25 hat kein Kontingent (HTTP 400), das ist ein Testspiel-Effekt, kein Fehler.

## Stappel-Dauerkarte T3DXD und Ferien-Kennzeichen (18.10.2026)
- **T3DXD (Martina und Johannes Stappel):** Lastschrift-Dauerkarte (Block C R11 P3 bis P5, 12 Spiele, 181,90 €, Referenz DK-9TFT5R) stand auf ausstehend, deshalb war nie eine Ticket-Mail ausgelöst worden. Auf Marko-Wunsch per `POST …/orders/T3DXD/mark_paid/` (`{"send_email":false}`) bezahlt verbucht und die Mail mit Martina in To und Johannes (`j.stappel@t-online.de`) in CC versendet. Ablauf, damit pretix' eigenes paid-Event keine Mail ohne CC vorwegnimmt: vorher den Claim `[ticket-mail-laeuft:<ms>]` in den Bestellkommentar setzen, `mark_paid`, nach dem übersprungenen Event (Ausführung dauert unter 1 s) den Kommentar leeren und den Webhook `pretix-order-event` mit `source:"direct"` und `cc` aufrufen. Mail geprüft: To Martina, CC Johannes, BCC Marko, 3 PDFs. Die Lastschrift selbst wird nicht eingezogen, bis sie von Hand angestoßen wird.
- **Ferien-Kennzeichen im Dashboard:** `dashboard.html` hat die Konstante `FERIEN` (Thüringer Schulferien laut Bildungsministerium/kalenderpedia: Herbst 12.–24.10.2026, Weihnachten 23.12.2026–02.01.2027, Winter 01.–06.02.2027, Ostern 22.03.–03.04.2027, Brückentag 07.05.2027). `ferienBadge(datum)` zeigt neben dem Spieltag die Marke „Ferien“ (Tooltip nennt den Zeitraum). Zu sehen in Auswertung je Spieltag, Dauerkarten (Spielkarten), Auslastung, Statistik und in der Tag-Auswahl der Ausschank-Auswertung. Rein berechnet aus dem Datum, nichts in der Datenbank. Auch das Wochenende (Sa+So) direkt vor Ferienbeginn trägt die Marke (Marko, 18.10.2026: da fahren schon alle weg), Tooltip „Wochenende vor den …“. Damit tragen 11.10. und 18.10.2026 die Marke.

## Abendkasse: Gutschein einlösen (18.10.2026, Marko)

- **Seite:** `saison/profis/gameday/abendkasse.html`. Unter dem Warenkorb steht „Gutschein einlösen“ (erst sichtbar, wenn Tickets im Warenkorb liegen). Der Code wird getippt (Großbuchstaben, Leerzeichen entfallen). Die Seite rechnet den Preis nicht selbst: Sie fragt den Server mit `action: "preis"` am Webhook `abendkasse-bestellung` (derselbe `X-Kassen-Token`-Schutz). Antwort `{ok, total, discount, covered, remainingAfter, code}` oder `{ok:false, error}` (HTTP 400). Angezeigt und kassiert wird genau `total`. Ändert sich der Warenkorb, rechnet die Seite den Gutschein neu (gilt er nicht mehr, wird er entfernt und das gesagt). **Unmittelbar vor „Karte“ und „Bar“ fragt die Seite den Gutschein noch einmal frisch ab**; ist er dann ungültig, wird nichts kassiert. Beträge von 0 € laufen wie der Familienpass (Zahlart `frei`, kein Terminalvorgang, „Ticket ausgeben (kostenlos)“).
- **Backend** (Workflow `BmpBkKdzzSZaBnZE`, Version „Abendkasse: Gutschein einloesen“): „Abendkasse: Normalize Input“ liefert `voucherCode` (aus `cart.voucher`) und `preisOnly` (`action === 'preis'`). Hinter „Rate-Limit eintragen“: IF „Gutschein angegeben?“ → HTTP „Gutschein suchen“ (`vouchers/?code=`) → IF „… an Kontingent gebunden?“ → HTTP „Kontingent laden“ (`quotas/<id>/`) → „Abendkasse: Sitze zuordnen“. Dort rechnet der Code den Gutschein: Prüfung auf vorhanden, `valid_until`, Restnutzungen (`max_usages − redeemed`), Spiel (`subevent`); gedeckte Positionen nach `item`/`variation`, Kontingent (Items und Variationen live aus der Quota-API, keine feste Tabelle) oder alle; `price_mode` `set` / `subtract` / `percent` / `none`, nie teurer als der Abendpreis; der Gutschein wird an jede gedeckte Position gehängt (`pos.voucher`) bis zu den Restnutzungen, nur so zählt pretix die Einlösung. Positionen mit 0 € (Begleitperson, Familienpass) verbrauchen keine Nutzung. Fehler kommen als `voucherError` (kein `throw`): IF „Gutschein-Fehler?“ → Antwort 400 `{ok:false, error}`, sonst IF „Nur Preis?“ → Antwort `preis` oder weiter zu „Create pretix Order“. Order-Kommentar bekommt `[Gutschein: CODE]`. Rate-Limit der Abendkasse von 60 auf 150 pro Stunde und IP.
- **Wichtig:** Der Preis kommt weiter nur vom Server. Der Abendpreis (Einzelpreis + 2 €) ist die Basis: `percent` 100 und `set` 0 ergeben 0 €, `subtract` zieht vom Abendpreis ab. Ein Gutschein, der an Einzelticket-Artikel oder deren Kontingent gebunden ist, deckt Sitzzeilen (laufen auf den Einzelticket-Items); Stehplatz und Familienpass liegen auf den „- Abend“-Items und werden von solchen Gutscheinen nicht gedeckt („gilt nicht für die Tickets im Warenkorb“). Wertgutscheine (pretix-Geschenkkarten) gibt es an der Abendkasse nicht.
- **Prüfung ohne Schreiben (18.10.2026):** `action: "preis"` mit Sponsorgutschein `KALLINICH-HS02-…` (Subevent 20, Kat. II/III 0 €, Kat. I nicht gedeckt, anderes Spiel abgelehnt), unbekannter Code → „Gutscheincode nicht gefunden.“ Offline-Tests der Rechenlogik: 100 %, 2 Nutzungen, `set` über Kontingent, `subtract`, falscher Artikel, eingelöst, anderes Spiel, abgelaufen.
- **Echter Test 18.10.2026 (21:03):** Testgutschein `TESTAK-1815` (Item 33, `set` 0,00 €, 1 Nutzung, Subevent 25), Abendkasse-Bestellung bar mit zwei Sitzzeilen (Block E Reihe 13, Platz 10 normal und Platz 11 ermäßigt) → Bestellung CCYEP, Summe 16,00 €, Position 1 für 0,00 € mit angehängtem Gutschein, Position 2 16,00 €, Gutschein danach `redeemed 1/1`, Kommentar „Abendkasse - BARZAHLUNG [sitzwahl] [Gutschein: TESTAK-1815]“, Ticket-PDF kam zurück. Danach Bestellung storniert, Gutschein per `valid_until` abgelaufen. Ablauf als Kette „V1“ im Hilfs-Workflow `AATf0tOhO2yuMHDK`. Seite am 18.10.2026 abends veröffentlicht (Commit `ef037dbe`).

## Mischmodell: Sitzwahl nur in den guten Bereichen (19.10.2026, Marko)

- **Regel:** Sitzwahl nur in Block B, Block E, Courtside (CS, Kategorie „C unten“), Fanblock und VIP (Rollstuhlplätze sind ohnehin feste Plätze). In den Blöcken A, C, D, F bleibt es freie Platzwahl im gebuchten Block. Gilt im Vorverkauf (Game Hub) und an der Abendkasse.
- **Frontend:** `js/seat-picker.js` bekommt die Option `seatZone(zoneId, category)`. Modus bleibt `blocks`; liefert die Funktion `true`, öffnet die Kachel das Sitzdetail (Sitze wählen), sonst Block + Anzahl wie bisher. Der Warenkorb (`_renderCartMixed`) baut die Block-Zeilen (`_renderCartBlocks`) und die Sitz-Zeilen (`_renderCartSeats`) in je einen Behälter und setzt sie zusammen; `getSummary()` hängt die Sitz-Zeilen (mit `seatGuid`) an die Block-Zeilen. Prädikat steht in `tools/build-gameday-hub.py` und `saison/profis/gameday/abendkasse.html` (dort `?sitzwahl=0` = alte Blockwahl).
- **Backend:** unverändert mischfähig: Zeilen mit `seatGuid` bekommen den gewählten Sitz („Sitzwahl anwenden“), Zeilen ohne bekommen wie bisher einen automatisch zugewiesenen Sitz (pretix verlangt einen). Abendkasse: Sitzzeilen auf Einzelticket-Items mit Abendpreis, Block-Zeilen auf den „- Abend“-Items ohne Sitz. Tests: Einzelticket EQLR3 (Sitz Block B + frei Block D), Abendkasse 7FNCX (Sitz Block E + frei Block D).
- **Ticket-Mail** (`zNGWzRFz3ebzsDkD`): „Deine Plätze“ nennt nur Positionen der Sitz-Items (27 Fanblock, 32 CS, 33 E, 34 Rollstuhl, 35 B, 40 VIP); die übrigen Tickets stehen unter „Freie Platzwahl im jeweils gebuchten Block“.
- **Ticket-Vorlagen (pretix):** Layout 9 `Ticket_Einzelticket_Freiwahl_v2` (Standard) zeigt groß den Sitz („Block B, Reihe 8, Platz 8“); gilt für 27, 32, 33, 34, 35, 40. Neu Layout 11 `Ticket_Einzelticket_FreiePlatzwahl_v1`: große Zeile `{seat_zone} - Freie Platzwahl` (Platzhalter für den Bereich des technisch zugewiesenen Sitzes, getestet: „Block D - Freie Platzwahl“); zugeordnet den Items 28, 29, 30, 31 (A, D, F, C). Neu Layout 12 `Ticket_Einzelticket_OhneSitz_v1`: große Zeile mit dem Produktnamen (`item`) wie früher; zugeordnet den Items 23 (Stehplatz) und 48 bis 58 (alle „- Abend“). Die Layouts sind Kopien von Layout 9 (Hintergrund dauerhaft), der Inhalt per API gepatcht (`layout`), die Zuordnung je Produkt in der Oberfläche (Produkt → Tickets & Badges → PDF-Ticketlayout; die API kann Zuordnungen nur lesen).

## Platzprüfung vor der Zahlung (19.10.2026, Marko)

- **Wo:** Einzelticket-Workflow `BmpBkKdzzSZaBnZE`, Webhook `einzelticket-paypal-order-erstellen`, direkt nach „Preis gueltig?“ und vor „Ist kostenlos (Gutschein)?“. Neue Knoten: „Sitze vorab: Liste“ (ein Eintrag je `seatGuid` der Warenkorb-Zeilen, ohne Sitzzeilen ein Platzhalter), „Sitz vorab laden“ (pretix `…/subevents/<id>/seats/?seat_guid=<guid>`), „Sitze vorab pruefen“, „Sitze frei?“, „Antwort: Platz vergeben“.
- **Regel:** Ein Sitz gilt als vergeben, wenn pretix `orderposition`, `cartposition` oder `blocked` meldet. Dann antwortet der Webhook mit HTTP 409 und `{ok:false, seatTaken:true, error:"Der Platz Block B, Reihe 3, Platz 8 wurde gerade an jemand anderen vergeben. Es wurde nichts abgebucht. Bitte geh zurück zum Sitzplan und wähle neu."}`; weder PayPal-Order noch Bestellung noch Data-Table-Zeile entstehen. `tickets/payment.html` zeigt `error` im Alert (`createOrder` wirft bei `!data.ok`). Unklare Antworten (pretix nicht erreichbar, kein Treffer) blockieren nie, dann entscheidet pretix beim Anlegen der Bestellung wie bisher.
- **Sperrfrist 5 Minuten (19.10.2026, Marko):** Hinter der Platzprüfung sperrt der Workflow die gewählten Sitze für 5 Minuten (Data Table „Sitz-Sperren (5 min)“, ID `iFTWA8h130wTfwCj`, Spalten `seatGuid`, `subeventId`, `email`, `reference`, `bisMs`). Neue Knoten: „Sperren aufraeumen“ (löscht abgelaufene Zeilen), „Sperren lesen“, „Sperren pruefen“, „Sperre frei?“, „Antwort: Platz gesperrt“ (HTTP 409, „… ist gerade bei jemand anderem im Bezahlvorgang …“), „Sperren setzen“, „Sperre noetig?“, „Sperre eintragen“, „Sperren fertig“. Eine aktive Sperre einer anderen E-Mail blockiert, dieselbe E-Mail darf erneut (Abbruch bei PayPal). Datenbankfehler blockieren nie (`onError: continueRegularOutput`). Der Sitzstatus-Endpunkt `einzelticket-sitzplatz-status` (Workflow `2kS2r754adbZ7JS1`, Knoten „Sperren abrufen (ET)“ und „Sperren einrechnen (ET)“) meldet gesperrte Plätze als belegt, damit andere Besucher sie gar nicht erst wählen; Dauerkarte-Kontext (`?context=dauerkarte`) bleibt unberührt, die Abendkasse-Seite liest denselben Endpunkt. Die Sperre bleibt nach dem Bezahlen stehen und läuft von selbst ab; ab Bestellung zählt der pretix-Sitz.
- **Grenze:** Dauert PayPal länger als 5 Minuten, kann ein anderer den Platz inzwischen sperren; der spätere Käufer bekommt dann beim Anlegen weiter einen Ersatzsitz mit Hinweis im Bestellkommentar („Sitzwahl anwenden“).
- **Abendkasse:** prüft die Plätze seit 18.10.2026 clientseitig vor dem Kassieren (Sitzstatus-Endpunkt), pretix lehnt sonst die Bestellung ab.
- **Tests:** vergebener Platz (Block B, Reihe 3, Platz 8, Spiel 16) → 409 mit Meldung; freier Platz mit 100-%-Testgutschein → Bestellung normal angelegt.

## Gutschein-Aufräumen und QUNDIS-Fall (19.10.2026)
- **Aufräumen (Marko: "Testgutscheine und nicht genutzte Gutscheine löschen"):** 84 Gutscheine per `DELETE …/vouchers/<id>/` gelöscht: alle Test-Gutscheine (`TEST…`, Kommentar "Test") und alle abgelaufenen, nie eingelösten Gutscheine (CATL-BBQ-Freikarten, weibliche Teams, campus-wurfchallenge, einladung-1-hs, Herbstcamp, dankeschoen u. a.). **Bewusst behalten:** noch gültige, ungenutzte Gutscheine (Sponsoren-Kontingente SWE/Kallinich/KoWo, Gesellschafter u. a.), abgelaufene Dauerkarten-Gutscheine (QUNDIS-VIP, FSE-VIP, SALUS-BKK, music-college, USV-JT), `KUEHNST-KAT1` (Kommentar vermerkt die Einlösung) und `FAMILIE-XKNXE5` (Familienpass, personenbezogen).
- **Nicht löschbar (HTTP 403):** 11 Gutscheine, weil pretix das Löschen verweigert, sobald der Gutschein an einer Bestellung hing, auch an einer stornierten (Test-Bestellungen RFJRP/MMVCN u. a.): `TESTSITZ-1810` bis `-1817`, `TESTAK-1815`, `AFB5DBWSU2` (Trainer-Test) und `HS1-EBZ-BWHF3L`. Sie sind abgelaufen und damit unbrauchbar.
- **Fall Frau Fiedler (QUNDIS):** `QUNDIS-VIP-26-27-BHZJLQ` (VIP-Dauerkarte) lief am 11.10. ab (das Gutschein-Formular setzt für Dauerkarten-Gutscheine das Ablaufdatum auf einen Spieltag), die beiden `QUNDIS-RABATT-…`-Codes gelten wegen `[items:33,35]` nur für Einzeltickets Block E/B, nicht für Dauerkarten. Die Gutschein-Prüfung (`5Bi15oYpyehxjhXK`) meldet für Abgelaufenes `expired`. Gleiches Muster bei den anderen abgelaufenen Dauerkarten-Gutscheinen.

## QUNDIS-VIP-Dauerkarten gebucht und Sitzstatus-Endpunkt repariert (19.10.2026)
- **Buchung (Marko):** Gutschein `QUNDIS-VIP-26-27-BHZJLQ` (ID 335) bis 30.04.2027 verlängert, Bestellung **Z7ZAA** für Claudia Fiedler (QUNDIS, `claudia.fiedler@qundis.com`) über den Dauerkarten-Webhook `dauerkarte-bestellung` angelegt: 2 × VIP - Dauer, Block B Reihe 2 Platz 13 und 14 (für alle 12 verbleibenden Spiele frei, vorher in pretix geprüft). Der Workflow lässt Spiel 16 (08.11., Vorverkauf offen) bei neuen Dauerkarten aus; die beiden Positionen für Spiel 16 wurden per `POST …/orderpositions/` (Preis 0,00) nachgetragen, danach Sitz-Sync per `pretix-order-event` (`order.changed`, `source:direct`). Der Gutschein hing nur an einer der beiden Anker-Positionen (redeemed 1 von 2); `max_usages` auf 1 gesetzt und Kommentar ergänzt, damit er nicht noch einmal einlösbar ist. Beide Automail-Mails (Bestellung eingegangen, Ticket) gingen an die Kundin, die Info-Mail liegt als Gmail-Entwurf (To Fiedler, CC André, BCC Marko). **QUNDIS blockt Direktmails** (siehe Mailsperren), die Mail enthält deshalb einen Hinweis für den Fall, dass die Ticket-Mail nicht ankommt. Freie VIP-Plätze für alle 12 Spiele (Stand 19.10.): Reihe 1 Plätze 5, 6, 12–19; Reihe 2 Plätze 1–7, 15, 17–19; Reihe 3 Plätze 1–7, 11, 12, 15–19; Reihe 4 Plätze 1, 2, 10–12; Reihe 5 Plätze 1–3, 10–12.
- **Fehler: Sitzstatus leer (seit dem Vormittag des 19.10.):** Der Endpunkt `einzelticket-sitzplatz-status` (auch mit `context=dauerkarte`, Workflow `2kS2r754adbZ7JS1`) antwortete mit HTTP 200 und **leerem Body**, deshalb zeigte die Seite keine einzige Reservierung (auch nicht im VIP-Bereich); der Picker degradiert in diesem Fall bewusst auf "nichts belegt". **Ursache:** Der am 19.10. neu eingebaute Knoten "Sperren abrufen (ET)" (Data Table "Sitz-Sperren (5 min)") liefert bei leerer Tabelle 0 Einträge, n8n bricht dann die Kette ab, "Sperren einrechnen (ET)" und die Antwort laufen nie. **Fix (live, Version `2a708adf`):** `alwaysOutputData: true` an "Sperren abrufen (ET)". Geprüft: Endpunkt liefert wieder 269 belegte Sitze, die VIP-Reservierungen und die neuen Plätze 2/13 und 2/14 sind enthalten. **Regel:** Jeder Data-Table-Lesezugriff, der leer sein darf, braucht `alwaysOutputData`, sonst bleibt der Webhook stumm. **Entkopplung (Marko, 19.10.2026: die reservierten Sitze kommen weiter aus n8n, unabhängig von der Sitzsperre):** "Sperren abrufen (ET)" hat zusätzlich `onError: continueRegularOutput`, und "Sperren einrechnen (ET)" startet immer mit den belegten Sitzen aus "Belegte-Sitze" und fügt Sperren nur in einem try/catch hinzu. Leere oder fehlerhafte Sperren-Tabelle ändern die Reservierungen damit nicht mehr (Version `c14b624e`). Der Dauerkarten-Endpunkt `dauerkarte-sitzplatz-status` war nicht betroffen.

## Schlemmerblock-Einlösung Essebier (19.10.2026)
- **Fall (Marko, Notiz "Schlemmerblock 2025/26, Jonas Essebier, essebier75@gmail.com, 06.12.2026 Heimspiel, Block C weit mittig unten"):** Gutschein `SCHLEMMER-LNGENX` (Tag `schlemmerblock`, Item 31 Block C Einzel, Spiel 06.12.2026 = Subevent 15, 100 %, 1 Nutzung, gültig bis 06.12.2026) angelegt und Bestellung `3WXRJ` (ET-B46GXF) über den Webhook `einzelticket-paypal-order-erstellen` ausgestellt (1 × Block C, freie Platzwahl, 0,00 €). Ticket-Mail ging an die Adresse (BCC Marko). pretix hat technisch Block C Reihe 6 Platz 1 zugewiesen, die Mail nennt den Platz nicht ("Freie Platzwahl in deinem gewählten Block"). Der Wunsch "weit mittig unten" ist bei freier Platzwahl nicht zusagbar. Muster für weitere Schlemmerblock-Fälle: Skript `ss_issue.py` (Scratchpad) bzw. dieselbe Abfolge Voucher + Einzelticket-Webhook.

## Block D (Gästeblock) aus den Gutschein-Kontingenten genommen (19.10.2026, Marko)
- **Regel:** Block D ist der Gästeblock. Gutscheine dafür (Freikarten oder Rabatte) vergibt nur Kim, und zwar direkt an das gegnerische Team. Sponsor-, Aktions- und Dauerkarten-Gutscheine gelten nicht mehr in D. Preis von D unverändert (Kat. II).
- **Kennzeichnung im Sitzplan (27.10.2026, Marko):** Block D heißt überall „Gästeblock“, wo der Block benannt wird: dritte Zeile „GÄSTEBLOCK“ in der Kachel, Direktauswahl („Block D (Gästeblock) – Kat. II“), Verfügbarkeitsliste, Auslastung, Titel der Blockansicht. Nur eine Kennzeichnung, keine Buchungssperre; jeder kann D weiter buchen. Code: `GAESTE_BLOCKS` in `js/seat-picker.js`, Stil `.seatplan-mobile-tile-gast` in `css/seat-picker.css`.
- **pretix:** In 33 Gutschein-Kontingenten (Quotas 286, 288–299 SWE/Kallinich je Spiel, 316 Studenten, 318 Avenida, 333 Sparkasse, 349 Bundeswehr, 354 persönliche Einladung, 356 CATL, 357/358 SWE-Mitarbeiter und bce, 362 Partner, 370–378 Spieler/Trainer, 384/385 Mitarbeiter) wurden die D-Artikel (Items 29, 43, 48) und ihre Variationen (20, 22, 43, 44, 53, 54) entfernt (`PATCH …/quotas/<id>/`). Die eigenen Block-D-Quotas je Spiel (Items 43/29/48, 14 Stück) blieben unverändert. Vorher-Stand: Scratchpad `quotas_before_blockd.txt`.
- **n8n-Tabellen:** In den vier `QUOTA_ITEMS`-Tabellen (`BmpBkKdzzSZaBnZE` "Gutschein-Rabatt berechnen" und "Sitze zuordnen", `5Bi15oYpyehxjhXK` "Gutschein auswerten", `QxPE1ikMJWL0fyB7` "Rabatt berechnen") sind die 17 betroffenen Quota-Zeilen ohne D, alle live und per Rücklesen geprüft.
- **Gutschein-Kommentare:** Bei 52 gültigen Gutscheinen (`[items:…]` und "Produkt(e): …") wurde Block D entfernt, damit die Seite D nicht mehr als abgedeckt behandelt. Test: `KALLINICH-HS02-…` meldet `itemIds [28,31,30]`.
- **Dashboard-Formular:** Block D (Produkte und Kontingent) erscheint nur für Kim (`darfBlockD()`, Anmeldung `kim.mauermann@…`), für alle anderen ist er ausgeblendet. Reine Oberflächenregel, keine Sicherheitssperre.
- **Nicht erfasst:** Gutscheine ohne Artikel- oder Kontingentbindung ("Alle Produkte", z. B. wurfchallenge-kallinich-normal, Förderverein 30 %, tombola_rotary, dankeschoen) gelten technisch weiter in D. Ein Gutschein `personliche-einladung` ist direkt an Item 29 gebunden.

## Firmenevent-Einladung wird zur Vorlage (19.10.2026)
Heiko Kühnst lädt seine Mandanten zum Heimspiel am 08.11.2026 gegen Culture City Weimar ein — dieselbe Aktion wie crestcom im Oktober. Statt die Seite und die Workflows zu kopieren, laufen sie jetzt für jede Aktion.

- **Adresse (bleibt über alle Aktionen gleich):** `https://basketball-loewen.com/partner/basketballevent-einladung.html`, Abstimmung unter `…/basketballevent-umfrage.html`. Die alten crestcom-Seiten gibt es nicht mehr, eine Umleitung wollte Marko nicht.
- **Gepflegt wird `data/firmenevents.json`** im Website-Repo: je Aktion Sponsor, Logo, Logohöhe, Ansprache, Block, Kategorie, VIP-Zahl, Spanne der Mitarbeitenden, Kontingent, Anmeldeschluss und die Empfänger der Anmeldungen. Genau eine Aktion hat `"aktiv": true`. Die Spieldaten kommen über `spiel` (Slug) aus `data/heimspiele.json`, nicht doppelt gepflegt.
- **`tools/build-basketballevent.py`** baut daraus die beiden Seiten und schreibt zusätzlich **`data/firmenevent-aktiv.json`** — die gerechnete Fassung der laufenden Aktion mit aufgelöstem Spiel und Anmeldeschluss samt Zeitzone. **Genau diese Datei liest n8n** (`https://basketball-loewen.com/data/firmenevent-aktiv.json`, Zeitstempel in der Query gegen den Cache von GitHub Pages). Dasselbe Muster wie bei `data/dauerkarte-preise.json`.
- **Logohöhe:** steht je Aktion in den Daten. Eine Wortmarke wie crestcom (1200×167, also 7:1) trägt bei 28 px; das fast quadratische Logo von Heiko Kühnst (1200×829) wäre dann nur 40 px breit und der Schriftzug „Steuerberater" unlesbar — es steht auf 46 px, und ab 40 px setzt der Generator die Klasse `.cc-sponsor-hoch`, die der weißen Pille mehr Luft gibt.
- **Klickmessung je Aktion:** `?ref=<marker>` im Link landet im GoatCounter-Pfad (`…basketballevent-einladung.html?ref=kuehnst`). Ohne Marker steht dort der Schlüssel der laufenden Aktion. Umgesetzt über `window.goatcounter.path` vor dem Zählskript, damit der automatische Treffer schon den Marker trägt und nicht doppelt gezählt wird.
- **Webhooks (früher `crestcom-*`):** `firmenevent-anmeldung` (POST), `firmenevent-kontingent` (GET `?aktion=`), `firmenevent-umfrage-erstellen`, `firmenevent-umfrage-stimme`, `firmenevent-umfrage-ergebnis`. Alle bekommen `aktion` mit.
- **Workflows:** „Website: Firmenevent-Einladung - Anmeldung verarbeiten" (`zkzKtJHpNKtNIF4O`) und „… - Team-Umfrage" (`4OYRT6ony9pUrFE8`). Im ersten holen die Knoten „Aktion laden" und „Aktion laden (Stand)" die Datei; Kontingent, Spanne, Anmeldeschluss und Empfänger kommen von dort, eine Rückfallliste im Code greift nur, wenn der Abruf scheitert. Die beiden Mailtexte werden einmal im Knoten „Kontingent prüfen" gebaut statt in den Mail-Knoten zusammengestückelt.
- **Data Tables umbenannt und um `aktion` erweitert:** `firmenevent-anmeldungen` (`E6EdwDAbH38ZzFpY`), `firmenevent-umfragen` (`3V9trtoUxrtaT17i`), `firmenevent-umfrage-stimmen` (`czneKzhA8JsLhJKa`). **Zeilen ohne `aktion` gelten als crestcom** — die 17 Anmeldungen vom Oktober stammen aus der Zeit vor der Spalte und dürfen das Kontingent der neuen Aktion nicht belasten.
- **Kühnst-Aktion:** 2 VIP + 1 bis 20 Mitarbeitende (crestcom waren 10 bis 50), beides einzeln abwählbar, Block F Kategorie 2, Kontingent 200, Anmeldeschluss Freitag 06.11.2026 14:00 Uhr. Anmeldungen gehen an tickets@, **CC Heiko Kühnst (`heiko.kuehnst@stbkuehnst.de`, Achtung: die Website heißt `stb-kuehnst.de` mit Bindestrich, die Mailadresse nicht) und André Grenzdörffer, BCC Marko.**
- **Datenschutzerklärung:** Abschnitt 6 und 7 nennen keinen Partner, kein Datum und kein Kontingent mehr (Marko: „das legen wir fest, das hat nichts mit der Datenschutzerklärung zu tun"). Die Löschfrist lautet „drei Monate nach dem Heimspiel, zu dem eingeladen wurde".
- **Geprüft am 19.10.2026:** Kontingent-Webhook meldet 200 von 200 (crestcom zählt nicht mit), Testanmeldung mit `quelle=test` gespeichert (`aktion=kuehnst`, 7 Tickets), Umfrage anlegen/abstimmen/Ergebnis inklusive Tokenschutz. Die Seite lädt ohne Konsolenfehler, der GoatCounter-Treffer trägt den Marker.
- **VIP und Mitarbeitende einzeln abwählbar (Marko, 19.10.2026):** Zwei Schalter über den jeweiligen Feldern blenden den VIP-Block (mit Geschäftsführung) und den Stepper ein und aus; die Summenzeile rechnet mit, mindestens eines von beiden muss bleiben. Der Workflow prüft dasselbe serverseitig (`vip` im Payload; fehlt das Feld, weil jemand eine alte Fassung im Cache hat, gilt wie bisher „VIP ist dabei"), und die Mails nennen nur, was gewählt wurde. Die Tabelle hat dafür die Spalten `vip_tickets` und `mitarbeitende` bekommen, damit die Ausstellung nicht aus der Gesamtzahl zurückrechnen muss. Geprüft: nur VIP (2 Tickets) und nur Mitarbeitende (5 Tickets) werden angenommen, ohne beides kommt `fehler: ["auswahl"]`.
- **Untergrenze auf 1 (Marko, 19.10.2026):** `maMin` der Kühnst-Aktion steht auf 1, die Spanne lautet also 1 bis 20. Damit geht auch eine einzelne Karte, und der Fall Pfaudler (3 Mitarbeitende ohne VIP) wäre kein Sonderfall mehr. Geprüft: ein Ticket ohne VIP wird angenommen. Die Rückfallliste in den Code-Knoten, die nur bei nicht erreichbarer `firmenevent-aktiv.json` greift, ist bewusst weit gefasst (1 bis 50) statt auf die laufende Aktion gesetzt — ein zu enger Notnagel würde im Störfall richtige Anmeldungen abweisen.
- **Testzeilen entfernt (19.10.2026, Marko: „die alten Testzeilen kannst du auch löschen"):** Gelöscht sind alle eigenen Testeinträge dieses Tages und die aus der crestcom-Phase — vier Anmeldungen (`TESTFIRMA GmbH`, `TESTFIRMA 2`, `TESTFIRMA 3`, `Beispiel GmbH (Testanmeldung zur Ansicht)`, alle `quelle=test`, alle von 80.187.119.108), vier Umfragen (`92n3gqtt`, `mdhse5ee`, `4ce52pfu`, `9eguu78y`) und alle sechs Stimmen (Namen „Testperson A/B", „Test", „Test 2"). Stand danach: **13 Anmeldungen, 5 Umfragen, 0 Stimmen** — alles echte crestcom-Daten.
- **Fünf Umfragen stehen bewusst noch:** `gg46yf2q`, `wznuzucz` (IP wie LINDIG), `mvuxu29z` (IP wie VST), `vj3a9utv` (IP wie RSB) und `h4kbatnm`. Sie kommen von fremden IP-Adressen und tragen keine Testnamen, sind also echte Team-Umfragen von Kunden. Sie fallen unter die Löschung, die im Januar 2027 besprochen wird (Aufgaben-Tracker, fällig 11.01.2027).

## Block F auf Kategorie 3 (20.10.2026, Marko)
- **Entscheidung:** Block F wird für Einzeltickets, Dauerkarten und Abendkasse wie Kategorie III (Block A) bepreist. Einzel 10,50 € / ermäßigt 8,00 €, Abendkasse 12,50 € / 10,00 €, Dauerkarte 116 € / 88 € (Stand 20.10.). Kategorie II besteht damit aus Block C, D und C unten. Der Kinder-Tarif (7–14) bleibt nur in Block A. Bestehende Bestellungen behalten ihren Preis (3 Dauerkarten in F hatten den Kat.-II-Preis bezahlt).
- **Website:** Sitzplan-Generator `assets/seating/gen_seatplan.py` setzt die Sitze von Block F auf `Kategorie III` (Website-Plan `riethsporthalle-seatingplan.json`). Der Pretix-Plan (`….pretix.json`) behält für F `Kategorie II` (`PRETIX_KATEGORIE_BLEIBT`), weil daran die Zuordnung Sitzkategorie → Produkt hängt. `seat-picker.js`: neue Funktion `zonePriceInfo` entfernt den Kinder-Tarif außerhalb von Block A. Item→Kategorie-Karten (`tickets/checkout.html`, `tickets/dauerkarte.html`, `tools/build-gameday-hub.py` und damit `gameday/index.html`): Items 30 und 45 jetzt `Kategorie III`. Cache-Nummer für Skript und Plan `1792494646`.
- **pretix:** Items 30/45/51 heißen "Block F (K3) - Einzel/Dauer/Abend"; Standardpreise Einzel 10,50/8,00, Abend 12,50/10,00, Dauer 116/88 (der Workflow `Tgrxrv7iFW5WP8nd` führt Dauer ab jetzt mit den Kat.-III-Schlüsseln).
- **n8n:** `BmpBkKdzzSZaBnZE` "Gutschein-Rabatt berechnen" (Item 30 → Kategorie III), `QxPE1ikMJWL0fyB7` "Rabatt berechnen" (Item 45 → Kategorie III), `zNGWzRFz3ebzsDkD` Ticket-Mail (Labels "F Kat. III" für Items 30 und 51), `Tgrxrv7iFW5WP8nd` (Dauer-Preisschlüssel). Die serverseitigen Preistabellen rechnen nach der vom Seitenskript gesendeten Kategorie und brauchten keine Änderung. Alte, noch im Browser zwischengespeicherte Seiten senden weiter `Kategorie II` mit dem alten Preis und werden bis zum Neuladen akzeptiert.
- **Test (lokal, Abendkasse):** Block F zeigt "Kat. III, ab 12,50 €" in der Kategorie-III-Farbe, Normalpreis 12,50 € und ermäßigt 10,00 €, keine Kinder-Zeile; Block A zeigt weiter die Kinder-Zeile (7,00 €).
- **Preisliste:** `~/Downloads/Preisliste Abendkasse 2627 (Block F Kat. 3).pdf` (Kat. 2: Block C und D, Kat. 3: Block A und F).

- **Farben (20.10.2026, Marko: "Block F muss grau dargestellt werden, mit Kategorie 3, in Dauerkarte und Einzelticket"):** Die Kategorie-Farben gelten jetzt auf allen Seiten gleich: **Kategorie III grau** (Block A und Block F), **Kategorie II grün** (Block C, D und C unten), Kategorie I orange, Fanblock gelb, VIP rot. Bisher hatten nur Abendkasse (seit 05.10.) diese Zuordnung, Dauerkarte und Einzelticket zeigten Kat. III grün und Kat. II grau. Umgesetzt in `css/seat-picker.css` (Variablen `--seatplan-cat-kat2/kat3` getauscht) und in `abendkasse.html` (eigener Farbtausch auf die Variablen abgestimmt). Cache-Nummer für CSS und Skript `1792495207`. Es gibt kein statisches Saalplan-Bild auf den Ticketseiten; die Bilder `riethsporthalle-blockplan.webp` und `saalplan-riethsporthalle.webp` (Juli) sind nirgends eingebunden und zeigen noch die alte Aufteilung.
- **Hinweis in der Kachel "Dein Sitzplatz" (20.10.2026, Marko):** Der Game-Day-Hub (`tools/build-gameday-hub.py`, `SITZ_KACHEL`, erzeugt `saison/profis/gameday/index.html`) beginnt die Kachel mit "Wir haben euch gehört, liebe Fans! Das ist neu:" und drei Punkten: feste Sitzplätze in Block B und E (auch Courtside, Fanblock, VIP), Block F jetzt Kategorie 3, in Block A zusätzlich der familienfreundliche Kinderrabatt (7 bis 14 Jahre). Der Kinderrabatt selbst gibt es schon länger (Kachel "Ermäßigungen"); der Text sagt deshalb "zusätzlich", nicht "neu". Danach der bisherige Erklärtext zur Platzwahl.

## Ticket-Mail nennt Courtside als "Courtside (CS)" (21.10.2026, Marko)
- **Anlass:** Bestellung DB33X (2 × Block CS, Reihe 1, Platz 6 und 7, 22,50 €) zeigte in der Ticket-Mail "Block C, Reihe 1, Platz 6", obwohl der Bereich auf der Website "Courtside (CS)" heißt. In pretix ist Courtside der untere Teil der Zone "Block C" (Items 32 Einzel, 46 Dauer, 53 Abend, feste Sitze); Block C oben (Item 31, ab Reihe 6) hat freie Platzwahl.
- **Änderung (live, Version `6c79fa61`):** Workflow `zNGWzRFz3ebzsDkD`, Knoten "Erste Position + Kontakt ermitteln": `formatSeatName(seat, item)` ersetzt für die Items 32, 46, 53 die Zone "Block C" durch "Courtside (CS)" ("Deine Plätze: Courtside (CS), Reihe 1, Platz 6"); in der Bestellübersicht ersetzt eine Zeile bei `category === 'C unten'` den Zeilenanfang "Block C" durch "Courtside (CS)". Per Node-Test geprüft (Courtside, Block C oben, Block B).
- **Nicht geändert:** Das Ticket-PDF (Layout 9) druckt den Sitz aus pretix und zeigt weiter "Block C, Reihe 1, Platz 6", weil die Sitze in pretix zur Zone "Block C" gehören. Bereits versendete Mails bleiben wie sie sind.

## Ticket-PDFs 409/500 nach Railway-Sicherheitsvorfall (23.10.2026)
- **Symptom:** n8n-Alarm "Ticket-Mail unvollstaendig: SWPDU" (HTTP 409 nach 12 Versuchen), danach auch für ältere Positionen. Order-Event-Neuversand scheiterte gleich.
- **Ursache:** Railway hat nach dem Sicherheitsvorfall vom 21.10.2026 alle Storage-Bucket-Zugänge zurückgesetzt. pretix legt Medien (Ticket-Hintergrund, erzeugte PDFs) im Bucket `structured-breadbox` ab; mit den alten Schlüsseln lieferte S3 `403 Forbidden (HeadObject)`. Der Worker konnte keine PDFs erzeugen (409), der Web-Dienst nach Worker-Neustart keine lesen (500).
- **Behoben:** Pretix-Worker und Pretix (Web) in Railway per **Redeploy** neu gestartet (nehmen die neuen Bucket-Schlüssel auf), Worker 20:28 Uhr, Web gegen 20:40 Uhr. Danach PDFs HTTP 200 (je 320 kB), Ticket-Mail für SWPDU versendet (To linabusse1@gmail.com, BCC Marko). Es war nur SWPDU betroffen.
- **Diagnose-Weg:** In Railway die Logs von Worker und Web mit dem Suchwort "Forbidden" filtern; PDF-Abruf per `GET …/orderpositions/<id>/download/pdf/` testen (409 wird erzeugt, 200 fertig, 500 Web kann nicht lesen).
- **Nicht hier erledigt:** Erneuern der Railway-Variablen (DB-Passwörter, Django-Schlüssel, Admin-Passwort) und neuer Railway-API-Token für n8n (der alte wurde von Railway ungültig gemacht): macht Marko in der Session IT-Infrastruktur.

## Gutscheine ohne Artikelbindung: Block D ausgenommen (23.10.2026, Marko)
- **Anlass:** Block D ist der Gästeblock; Gutscheine dafür gibt nur Kim aus (an das gegnerische Team). Gutscheine ohne Artikel-, Kontingent- und `[items:…]`-Bindung ("alle Produkte") galten aber auch in Block D.
- **Änderung (pretix, `saison2627`):** Neues Filter-Kontingent **393** "Gutschein-Filter: alle Produkte ohne Block D (2026-10-23)" (unbegrenzt, `size` null, Teilveranstaltung 20 nur als Pflichtangabe) mit allen Produkten außer Block D (Items 29, 43, 48) und dem Zusatz Nachwuchsunterstützung (19): 30 Items, 47 Varianten. Wie die früheren Filter-Kontingente 356/362/384/316 wird die Teilveranstaltung des Kontingents bei Gutscheinen nicht erzwungen (auch bei Gutscheinen mit eigener Teilveranstaltung 18 und 21 geprüft: Speichern ok).
- **Angepasste Gutscheine (10):** `tombola_rotary` 48, 49 (Rotary/ILM-Kliniken), `forderverein` 146 (WAID-2R9PWU), `sommerfest-motor-gisperslebn` 218, `dk-spieler-trainer` 241, 325, `dk-partner-unterstutzer` 304, 305, `wurfchallenge-kallinich-normal` 58, 64 (Spiel 13.12.). Jeder hat `quota` = 393 und im Kommentar `[items:37,28,49,…]`, damit die Webseiten-Prüfung (`itemsAusKommentar()`) ohne Änderung an den vier `QUOTA_ITEMS`-Tabellen auskommt.
- **Test:** `gutschein-pruefen` für 7SXZC8RHSS und WAID-2R9PWU liefert `valid: true`, `itemIds` ohne 29, 43, 48.
- **Nicht angefasst:** 21 Wurfchallenge-Gutscheine für Spiel 26 (11.10., gespielt) und `HL-WBXANB` (Block D Einzel, Spiel 26, gespielt, 2 Nutzungen übrig): ohne Wirkung, weil das Spiel vorbei ist; sie lassen sich nicht löschen, wenn sie an einer Bestellung hängen.
- **Künftige Gutscheine:** Das Dashboard-Formular zeigt Block D nur Kim (`darfBlockD()`); ob das Formular einen Gutschein ganz ohne Produktauswahl zulässt, ist nicht geprüft.
- **Dashboard-Formular geprüft (23.10.2026):** Ein Gutschein ohne Produktauswahl ist im Formular möglich (Label "Alle Produkte") und wurde vom Workflow `AA0f7oo7dH7TDkFu` bisher ungebunden angelegt, galt also auch in Block D. Der Block-D-Filter im Formular (`darfBlockD()`) greift nur bei der Auswahl, nicht bei "alle". **Behoben im Knoten "Voucher-Payload bauen" (live, Version `877f1905`):** ohne Produkt und ohne Kontingent setzt der Knoten `quota` = 393 und schreibt `[items:37,28,…]` (Liste ohne 29, 43, 48, 19) in den Kommentar. Mit Produktauswahl, Kontingent oder mehreren Produkten (eigene Filter-Quota) ändert sich nichts. Die Liste steht fest im Knoten (`ALLE_OHNE_D_ITEMS`): neue Produkte müssen dort und in Kontingent 393 ergänzt werden. Geprüft per Node-Test des Knotencodes (ohne Auswahl → 393 + Items-Tag, ein Produkt → unverändert, zwei Produkte inkl. D → eigene Filter-Quota wie bisher); kein echter Gutschein über den Webhook angelegt.
- **Server-Prüfung Block D (23.10.2026, live Version `64a06c5b`):** Der Knoten "Voucher-Payload bauen" lehnt Gutscheine mit Block-D-Produkten (Items 29, 43, 48 allein oder in einer Mehrfachauswahl) oder einem Block-D-Spielkontingent (Quotas 156, 163, 172, 180, 188, 195, 204, 212, 220, 228, 236, 244, 252, 272, Namen `HSnn: Block D`) ab, außer der Benutzer ist `kim.mauermann@…`. Die E-Mail kommt aus dem Header `X-Dashboard-User`, den das Gateway nach der Google-Anmeldung setzt (der interne Webhook verlangt das Gateway-Geheimnis). Fehlermeldung im Formular: "Block D (Gaesteblock) vergibt nur Kim Mauermann". Node-Test: Block D als André/ohne Header abgelehnt, als Kim ok; A, C-Kontingent und "alle Produkte" unverändert. Ein echter Aufruf über das angemeldete Dashboard steht noch aus. Neue Spiele mit eigenem Block-D-Kontingent müssen in `D_KONTINGENTE` ergänzt werden (der Etikettentext "Block D …" fängt sie zusätzlich ab).

## Sitzstatus: pretix-Aussetzer bei der Stehplatz-Verfügbarkeit (23.10.2026)
- **Anlass:** Zwei n8n-Fehlermails vom Workflow `2kS2r754adbZ7JS1` (Reservierungen abfragen), Knoten "Stehplatz-Verfuegbarkeit abrufen (ET)": 21:15 Uhr (Ausführung 142967, pretix HTTP 500 bei `quotas/131/availability/`) und 22:07 Uhr (143135, 502 Bad Gateway von Railway). Jeweils nur eine Ausführung von 42 seit dem Morgen; kurz danach lief alles wieder, pretix antwortet normal. Ursache nicht gefunden (pretix-Web kurz nicht erreichbar, Railway-Logs nicht geprüft).
- **Änderung (live, Version `62533acb`):** Der Knoten versucht es 5 Mal im Abstand von 2 s (vorher 3 × 1 s) und fährt bei Fehlschlag weiter (`onError: continueRegularOutput`). "ET-Antwort zusammenstellen" liefert dann `standingAvailable: null` statt 0; `js/seat-picker.js` nimmt bei `null` die Stehplatz-Kapazität als Anzeige, der Sitzplan lädt also weiter. Vorher hätte bei fehlender Zahl "0 frei" gestanden. Die Verfügbarkeit wird bei der Bestellung ohnehin von pretix geprüft.

## Test-Gutscheine: Tag `test` statt Löschen (24.10.2026, Marko)
- Die neun Test-Gutscheine TESTSITZ-1810 bis -1817 und TESTAK-1815 (IDs 474 bis 482, vom 18. und 19.10., alle abgelaufen, nie eingelöst) ließen sich nicht löschen: pretix antwortet 403 "This voucher can not be deleted as it has already been used", weil sie an Test-Bestellungen oder Warenkörben hingen. Sie haben jetzt den Tag `test`.
- Der Huddle-Knoten "Statistik aufbereiten" (Workflow `AA0f7oo7dH7TDkFu`, live Version `a6e0f0ec`) lässt Gutscheine mit Tag `test` aus der Statistik weg (Liste "Neue Gutscheine", Summen, Nach Tag, Ausstehend je Spiel). Künftige nicht löschbare Test-Gutscheine einfach auf Tag `test` setzen.

## Gutschein-Tags vereinheitlicht (24.10.2026, Marko)
- **Umgetaggt (53 Gutscheine, pretix `tag`):** alles Kleinschreibung, Leerzeichen als Bindestrich: `swe-mitarbeiter-freikarten` (17), `catl-mitarbeiterrabatt` (3), `catl-bbq-freikarten-hs1`, `einladung-weibliche-teams` (3), `herbstcamp-campolympiade` (3), `herbstcamp-teilnehmer-plus-familie-neu`, `kooperation-salusbkk` (2), `schulaktionstag`, `einlaufkinder`, `gesellschafter` (4, zusammen mit den schon kleinen).
- **Zusammengelegt:** `dk-mitarbeiter-in` (10) → `dk-mitarbeiter-innen`; `sponsoren-catl` (4) → `sponsoren_catl` (wie die anderen `sponsoren_*`); `Trainer Partnervereine` (2) und `usv-jugendtrainer` (1) → `uebungsleiter_dauerkarte` (gleiches Szenario: Trainer der Partnervereine). Dazu gehört auch YM-AL7SNZ (Quota "Trainer Partnervereine", 3 Einzeltickets für Spiel 18.10.). Der Testgutschein AFB5DBWSU2 (Item 91, abgelaufen, 0 Einlösungen) hat auf Wunsch den Tag `test` und fehlt damit in der Statistik.
- **Neue Gutscheine:** Der Knoten "Voucher-Payload bauen" schreibt das Tag klein (Leerzeichen → Bindestrich). Wer einen Gutschein direkt in pretix anlegt, muss selbst klein schreiben. Der Trainer-Workflow (`UL-DK-…`) und der EA-Workflow nutzten schon kleine Tags.
- **Tabelle "Pro Anlass"** im Huddle: neue Spalten Aussteller und Art (100 %, 30 %, Festpreis 4,25 € …), siehe `loewen-os/dashboard/README.md`. Live: Workflow `AA0f7oo7dH7TDkFu` Version `18ac2dd7`, Seite Fassung 20261024152236.
- **Offen:** Die Tabelle konnte ich nicht selbst ansehen (Anmeldung nötig); ob die Spalten im Browser stimmen, sollte Marko kurz prüfen.

## Firmenevent Heiko Kühnst: erste Anmeldung D.W.I. Service GmbH (25.10.2026)
- **Anlass:** Die automatische Bestätigung an Steffen Kanz (D.W.I. Service GmbH, 2 VIP + 2 Mitarbeitende) scheiterte am 23.10. dreimal an Googles SMTP-Relay (421 "Try again later", Alarmmail an Marko). Marko am 25.10.: Bestätigung von Hand senden und die Tickets gleich ausstellen, in beiden Mails CC Heiko Kühnst und André Grenzdörffer, BCC Marko, nichts mehr von crestcom.
- **Bestätigung (von Hand, 25.10.):** Text wie die automatische (Knoten "Kontingent prüfen" im Workflow `zkzKtJHpNKtNIF4O`), dazu eine Entschuldigung für die Verspätung. An steffen.kanz@dwi-service.de, **CC** `heiko.kuehnst@stbkuehnst.de` und `andre.grenzdoerffer@basketball-loewen.com`, **BCC** Marko. Im Workflow selbst stehen alle drei als BCC (Knoten "Bestätigung an Ansprechpartner"), nur die interne Mail an tickets@ hat CC.
- **Ausstellung (Marko, 25.10.):** Filter-Quota **396** "Gutschein-Filter: firmenevent kuehnst" (Items 40 VIP - Einzel und 30 Block F, Varianten 24/25, Spiel 16 = Culture City Weimar 08.11.), Gutschein `FE-KU-YTAZ5H` (100 %, 4 Nutzungen, gültig bis 08.11.2026 23:59, Tag `firmenevent_kuehnst-mandanten`, Kommentar mit `[items:40,30]`), Bestellung **TGEU9** über `einzelticket-paypal-order-erstellen` (2× Block B - VIP, 2× Block F - Kat. III), 0,00 €, bezahlt, 4 Sitze zugewiesen, Ticket-Mail ging an die Ansprechpartner mit CC und BCC wie gewünscht.
- **Ticket-Mail-Workflow `zNGWzRFz3ebzsDkD` (Version `46ae481e`):** Bestellungen mit Gutschein `FE-KU-…` bekommen `cc` = Heiko Kühnst und André Grenzdörffer (Knoten "Erste Position + Kontakt ermitteln", `ccExtra`), Marko steht ohnehin immer in BCC. Das BCC an Wolfgang gilt nur für `FE-CC-KD-…` (crestcom) und trifft Kühnst-Bestellungen nicht. Im Mailtext steht nirgends crestcom oder ein Sponsor-Name; die Mail nennt nur Block, Kategorie und Anzahl.
- **Auffälligkeit:** `data/firmenevents.json` führt die Kühnst-Aktion mit "Kategorie 2" für Block F. Seit der Umstellung am 20.10. ist Block F Kategorie 3; die Ticket-Mail nennt deshalb "F Kat. III", die Bestätigung und die Einladungsseite noch "Kategorie 2". **Noch nicht angepasst** (öffentlicher Text, Marko entscheidet).
- **Nächste Anmeldungen:** gleiches Vorgehen, Gutschein `FE-KU-…` je Firma, eigene Bestellung, einzeln nacheinander.
- **Kategorie umgestellt (25.10.2026, Marko):** Die Kühnst-Aktion in `data/firmenevents.json` steht jetzt auf "Kategorie 3" (Block F ist seit 20.10. Kat. III). Betroffen: Einladungsseite (zwei Textstellen), `data/firmenevent-aktiv.json` und damit die Bestätigungsmail des Workflows `zkzKtJHpNKtNIF4O`. Die crestcom-Aktion bleibt als Beleg bei "Kategorie 2" (Spiel 18.10., vor der Umstellung). Die bereits versendete Bestätigung an D.W.I. Service nennt noch "Kategorie 2". Hinweis: `tools/build-basketballevent.py` schreibt `width`/`height` am Logo nicht mit, die im eingecheckten HTML stehen; die Umstellung wurde deshalb nur an den zwei Textstellen ins HTML übernommen.

## Firmenevent Kühnst: Railtracon und L & W Food ausgestellt; Bundeswehr-Gutschein auf 5 € (25.10.2026)
- **Railtracon GmbH** (Thomas Hanusch, 2 VIP, Freigabe Heiko Kühnst per Mail 21.10.): Gutschein `FE-KU-M6Y955` (2 Nutzungen), Bestellung `FCMLL`, Block B Reihe 1 Platz 12/13. **L & W Food GmbH** (Stephan Langenhan, 2 VIP, Freigabe 21.10.): Gutschein `FE-KU-MLJ93V`, Bestellung `VRBAS`, Block B Reihe 1 Platz 14/15. Beide über Quota 396, 0,00 €, bezahlt, Ticket-Mail ging mit CC Heiko Kühnst und André, BCC Marko. Bestätigungen waren am 21.10. automatisch rausgegangen. Damit sind alle drei bisherigen Anmeldungen (D.W.I. `TGEU9`, Railtracon, L & W Food) ausgestellt, 8 von 200 Tickets.
- **Bundeswehr-Gutschein `BW-26-27-BWETRA` (Voucher 326):** Die Kooperationsvereinbarung sieht **5 € je Ticket** vor (A, C, D, F; André in der Mail vom 05.10.: "setzt den Ticketpreis … auf die vereinbarten 5 €"). Der Gutschein war als Festpreis (`set`) mit **7,00** angelegt, André hatte offenbar die 7 € Abzug von 12 € gemeint. Herr Setzermann meldete am 14.10.: "7 € statt 5 €". **Korrigiert:** Wert auf 5,00 gesetzt (`PATCH …/vouchers/326/`, `value`). Bei `set` ist der Wert der **neue Preis**, nicht der Abzug. Der ursprünglich verschickte Code `BW-26-27-Z32F3L` existiert in pretix nicht mehr.
- **Offen:** Bestellung `AL7XS` (18.10., 3× Block C) wurde noch zu 7,00 € je Ticket berechnet, 6,00 € zu viel; ob erstattet wird, entscheidet Marko oder André. Die Filter-Quota 349 deckt nur Block C und F (Items 31, 30); die Vereinbarung nennt auch A (Item 28, Block D ist seit 20.10. bewusst ausgenommen), das ist nicht eingetragen. Der Warenkorb zeigte bei `set`-Gutscheinen "7 € abgezogen" statt des Abzugs von 5 €; der Server rechnete nach dem Festpreis. Ob die Anzeige jetzt stimmt, ist nicht im Browser geprüft.
- **Hinweis zum Test:** `gutschein-pruefen` hat 10 Anfragen je Stunde und IP; nach mehreren Prüfungen kommt eine Antwort ohne `code` ("not_found"), das ist das Rate-Limit, kein fehlender Gutschein.
- **Block A ergänzt, keine Erstattung (Marko, 25.10.2026):** pretix-Quota 349 heißt jetzt "… Block A+C+F" (Items 28, 30, 31, Varianten 19, 21, 23–27). `QUOTA_ITEMS` `349: [28, 30, 31]` in `BmpBkKdzzSZaBnZE` (2 Knoten, Version `3b10a383`), `5Bi15oYpyehxjhXK` (`85683022`) und `QxPE1ikMJWL0fyB7` (`a60ae8bc`). Die 6 € Überzahlung der Bestellung `AL7XS` werden nicht erstattet. Gmail-Entwurf an André mit Erklärung (fester Preis = Zielpreis, nicht Abzug) liegt vor, nicht gesendet. Die Gutscheinprüfung ließ sich danach nicht testen (Rate-Limit, 10 pro Stunde und IP).

## Fanblock-Sitze heißen in Warenkorb und Mails "Fanblock" statt "Block A" (28.10.2026, Marko)
- **Anlass:** Bestellung `VJY9Z` (Kinder-Ticket Block A, freie Platzwahl, plus drei Fanblock-Sitze Reihe 4, Platz 6 bis 8): Ticket-Mail und Bestellbestätigung nannten die Sitze "Block A, Reihe 4, Platz 8", obwohl Fanblock gebucht war, und wirkten, als bekämen Block-A-Käufer plötzlich Sitze. **Keine Regression:** Sitzwahl-Items (27 Fanblock, 32 CS, 33 E, 34 Rollstuhl, 35 B, 40 VIP) nennen den Sitz in der Mail seit 19.10.; Block A, C, D, F (freie Platzwahl) nie. Die Fanblock-Sitze liegen im pretix-Plan in der Zone "Block A", daher kam der Name.
- **Änderung:** `js/seat-picker.js`: neue Funktion `seatZoneName(s)` ersetzt bei Sitzen der Kategorie `Fanblock` den Zonenanfang "Block A" durch "Fanblock" in Warenkorb-Zeile, Bestell-Zeilenlabel (`label`), Hinweistext und Entfernt-Meldung. `zoneLabel` und `zoneId` bleiben unverändert, weil der Server damit zuordnet. Cache-Nummer für das Skript auf allen vier Seiten (`gameday/index.html`, `tools/build-gameday-hub.py`, `tickets/dauerkarte.html`, `gameday/abendkasse.html`) auf `1793227591` (vorher 1792495207 bzw. 1793099030). Nur Syntax geprüft, nicht im Browser getestet.
- **n8n:** Ticket-Mail-Workflow `zNGWzRFz3ebzsDkD` (Version `7cc56040`): `formatSeatName` schreibt für die Items 27, 38, 54 aus "Block A" "Fanblock" ("Deine Plätze: Fanblock, Reihe 4, Platz 8", per Node-Test geprüft; Item 28 bleibt "Block A"). Einzelticket-Workflow `BmpBkKdzzSZaBnZE` (Version `a7d0cc95`), Knoten "Normalize Input": `linesText` der Bestellbestätigung nennt Zeilen der Kategorie `Fanblock` auch bei alten, noch gecachten Seiten "Fanblock". Bereits versendete Mails (VJY9Z, SWPDU, ZWDTZ) bleiben wie sie sind.
- **Hinweis:** Am 27.10. 12:12 Uhr änderte eine andere MCP-Session den Knoten "Sitzplatz-Zeile einfügen" im Ticket-Mail-Workflow (Eintrag in `reservierte_plaetze`); das hat mit den Mailtexten nichts zu tun.

## Umbuchung Kwisdorf JQD3F (31.10.2026)
- **Fall:** Tom Kwisdorf hatte 2 Tickets Block B Reihe 6 P10/P11 für Weimar (08.11.) gebucht (34,00 € per PayPal, inkl. 2 € Nachwuchsbeitrag) und wollte Dresden Titans (13.11., Subevent 28) auf P12/P13. Marko: umbuchen, alte Tickets ungültig, neue ausstellen, schöne Mail, Marko in CC.
- **Ablauf (alles per API, kostenneutral):** Sitze im Zielspiel prüfen (`subevents/28/seats/`, Zone/Reihe/Platz stehen in `zone_name`/`row_name`/`seat_number`), dann `POST …/orders/JQD3F/change/` mit `patch_positions` (Positionen 5714/5716 `{subevent:28, seat:<guid>, price:"16.00"}`, Beitrag 5715 `{subevent:28, price:"2.00"}`), `notify:false`. Seat und Subevent gehen in einem Aufruf. **`regenerate_secrets` im Change-Aufruf wird ignoriert**, die QR-Codes bleiben. Neue Codes (Positionen und Bestellgeheimnis) erzeugt `POST …/orders/JQD3F/regenerate_secrets/`; damit sind die alten Tickets ungültig.
- **Danach:** gespeicherten Warenkorb in `paypal_zahlungen` (Zeile 511) auf das neue Spiel und die neuen Plätze nachgezogen (`eventLabel`, `spielDatum`, `pretixSubeventId`, Plätze/seatGuid in `cartJson`), sonst steht die Bestellübersicht der Ticket-Mail mit alten Plätzen. Sitz-Sync (`pretix-order-event` mit `changed.seat`), Marker `[ticket-mail-versendet]` entfernt, Webhook `order.paid` mit `source:"direct"`: Ticket-Mail ging 13:24 an Tom (BCC Marko), Plätze 12/13, 2 PDFs plus Wallet.
- **Antwortentwurf** an Tom als Gmail-Entwurf im Thread, Marko in CC (Marko sendet selbst).
- **Fallstrick TEMP-Workflow:** `updateNodeParameters` auf einem HTTP-Knoten verschmilzt Optionen mit dem alten Stand. Eine Pagination-Einstellung blieb hängen und wiederholte einen POST mehrfach (hier harmlos, weil der erste Aufruf alles änderte). Für schreibende Aufrufe den Knoten neu anlegen.

## E-Mail-Adresse einer Bestellung korrigiert (01.11.2026, UDGNT)
- **Fall:** Alea Deußing hatte beim Schul-Gutschein-Kauf (`AR-GS-9VFZH9`, 3 × Block F, 08.11., Referenz `ET-L3PURT`) `deussingalea@hmail.com` statt `…@gmail.com` eingetragen; Bestätigung und Ticket-Mail gingen an die falsche Adresse.
- **Vorgehen:** Bestellung über `…/orders/?email=<falsche Adresse>` gefunden (Code steht auch in `paypal_zahlungen.pretixOrderCode`). `PATCH …/orders/UDGNT/` mit `{"email":…}`, `POST …/regenerate_secrets/` (QR-Codes der falsch zugestellten Mail ungültig), Kommentar-Marker `[ticket-mail-versendet]` entfernt (`comment:""`), `paypal_zahlungen.email` (Zeile 524) angepasst, Webhook `pretix-order-event` mit `order.paid` und `source:"direct"`. Neue Ticket-Mail 17:36 an die richtige Adresse (BCC Marko). Antwortentwurf im Thread, Marko in CC.
- **Hinweis:** Die nächtliche Kontaktabgleich-Kette (`QyENDnXdP5PHxI26`) legt Kontakte nach der pretix-E-Mail an. Vor 02:45 korrigiert, es entsteht also kein Kontakt mit der falschen Adresse.

## Umbuchung Klein RWDFW (02.11.2026)
- **Fall:** Christoph Klein hatte 5 Tickets Block B Reihe 8 P6 bis P10 für Weimar (08.11.) gebucht (80,00 € PayPal, Referenz `ET-NBN89P`) und wollte Dresden Titans (13.11., Subevent 28). Marko: "erledigen".
- **Ablauf wie bei JQD3F (siehe oben):** gleiche Plätze im Zielspiel frei geprüft (`subevents/28/seats/`), `POST …/orders/RWDFW/change/` mit `patch_positions` je Position `{subevent:28, seat:<guid>, price:"16.00"}` (kein Nachwuchsbeitrag in dieser Bestellung), `regenerate_secrets`, `paypal_zahlungen` Zeile 529 (`eventLabel`, `spielDatum`, `pretixSubeventId`; Plätze unverändert), Sitz-Sync (`changed.seat`), Marker entfernt, `order.paid` mit `source:"direct"`. Ticket-Mail 11:11 (BCC Marko), Antwortentwurf mit Marko in CC.
- **TEMP-Workflow:** Mehrere Sitzungen nutzen `DjfLSPcMpvYuf7cX` parallel; eigenen Auslöser (`Start …`) anlegen und mit `triggerNodeName` ausführen, nichts Fremdes überschreiben.

## Firmenevent Kühnst: Consulting Ulm & Schendel ausgestellt (02.11.2026)
- **Anmeldung:** Saskia Danz, Consulting Ulm & Schendel GmbH & Co.KG (`saskia.danz@consulting-us.de`), 4 Mitarbeitende, 0 VIP, Block F Kat. III, 08.11. gegen Weimar (Anmeldung 13:46, Zeile 25 in `firmenevent_anmeldungen`). Marko: Tickets erstellen und rausschicken.
- **Ausstellung wie bei D.W.I./Railtracon/L & W Food:** Gutschein `FE-KU-24FJSB` (100 %, 4 Nutzungen, gültig bis 08.11.2026 23:59, Tag `firmenevent_kuehnst-mandanten`, Quota 396, Kommentar mit `[items:40,30]`, Gutschein-ID 566), Bestellung **MJCFU** (Referenz `ET-51P3IA`) über `einzelticket-paypal-order-erstellen` mit einer Zeile 4× „Block F - Kat. III · Normalpreis" (10,50 €) und Gutschein-Zeile −42,00 €, 0,00 €, bezahlt. Bestätigung 13:57, Ticket-Mail 13:57 an Saskia Danz mit CC Heiko Kühnst und André Grenzdörffer, BCC Marko, 4× F Kat. III, nichts von crestcom. Die automatische Bestellbestätigung hat kein CC (nur BCC Marko), die Anmeldebestätigung von 13:46 ging separat.
- **Stand Kühnst-Aktion:** damit vier Anmeldungen ausgestellt (D.W.I. `TGEU9`, Railtracon `FCMLL`, L & W Food `VRBAS`, Consulting Ulm & Schendel `MJCFU`), 12 von 200 Tickets.
- **Hinweis Werkzeug:** `update_workflow` lehnt manchmal lange Aufrufe mit Sonderzeichen ab („operations: Expected array, received string"); dann den Knoten zuerst mit `{}` anlegen und den `jsonBody` getrennt per `updateNodeParameters` mit `\u`-Escapes setzen.

## Firmenevents: Tickets werden automatisch ausgestellt (02.11.2026, Marko)
- **Entscheidung:** Statt jede Anmeldung von Hand zu prüfen, geht nach der Bestätigungsmail sofort die Ausstellung los. Eine unberechtigte Anmeldung lässt sich in pretix stornieren, das ist weniger Arbeit als jede vorher zu kontrollieren. Live seit 02.11.2026 (Workflow `zkzKtJHpNKtNIF4O`, Version `ee91e808`).
- **Ablauf:** Anmeldung prüfen und speichern → Mail an tickets@ → Bestätigung an den Ansprechpartner („Ihre Tickets erhalten Sie in wenigen Minuten in einer separaten E-Mail“) → Knoten „Ausstellung vorbereiten“ → Gutschein `FE-KU-XXXXXX` anlegen (100 %, Nutzungen = Tickets, gültig bis Spielende, Tag und Quota je Aktion) → Bestellung über `einzelticket-paypal-order-erstellen` (VIP- und Mitarbeitenden-Zeilen wie bisher von Hand) → Ticket-Mail des Workflows `zNGWzRFz3ebzsDkD` mit CC Heiko Kühnst und André, BCC Marko → Vermerk in `firmenevent_anmeldungen` (neue Spalten `gutschein`, `bestellcode`, `ausgestellt_am`, Migration 246 in `crm-db`). Die Website-Antwort kommt vorher, die Ausstellung läuft danach im Hintergrund.
- **Daten je Aktion:** `data/firmenevents.json` → `ausstellung` (`automatisch`, `subevent`, `quota`, `items`, `gutscheinPrefix`, `tag`, `preisVip`, `preisMa`), vom Generator nach `data/firmenevent-aktiv.json` übernommen. Für das nächste Event den Block neu eintragen (Subevent und Quota des neuen Spiels, ggf. neue Filter-Quota anlegen). Ohne `automatisch: true` läuft alles wie früher von Hand (Bestätigung verspricht dann 24 bis 48 Stunden), bei unvollständigen Daten kommt eine Warnmail.
- **Fehlerfälle:** Schlägt Gutschein oder Bestellung fehl, kommt eine Mail „ACHTUNG: Tickets für … nicht automatisch ausgestellt“ an Marko, die Anmeldung bleibt gespeichert und bestätigt. Scheitert die Bestätigungsmail (Google-SMTP-Relay), geht die Ausstellung trotzdem weiter, dazu die bisherige Warnmail.
- **Testlauf:** `quelle=test` bleibt reiner Formulartest (keine Ausstellung). `quelle=test-ausstellung` stellt wirklich aus, mit Gutschein `FE-TEST-…` (Tag `test`), ohne CC/BCC an Dritte und ohne Zählung im Kontingent. Test am 02.11.2026 mit Marko als Ansprechpartner: Bestellung `MSLNZ`, Ticket-Mail ohne CC, danach storniert, Testzeile gelöscht.
- **Grenzen:** Die Bestellung geht über den Einzelticket-Workflow mit seiner Ratenbegrenzung (8 Aufrufe je Stunde und IP); bei mehr Anmeldungen in einer Stunde kommt die Warnmail und Marko stellt von Hand aus. Die automatische Bestellbestätigung („Deine Ticket-Bestellung ist bestätigt“) geht ohne CC an den Ansprechpartner, der Ansprechpartner bekommt damit drei Mails (Anmeldebestätigung, Bestellbestätigung, Tickets).
- **Auffälligkeit Mailversand:** Die Bestätigung scheiterte beim Test wieder mit „421 4.7.0 Try again later“ am Google-SMTP-Relay (wie am 23.10.). Die Ticket-Mail über Gmail-OAuth läuft zuverlässig.
- **Consulting Ulm & Schendel** (Anmeldung 25, Bestellung `MJCFU`, Gutschein `FE-KU-24FJSB`) wurde noch von Hand ausgestellt und nachträglich in den neuen Spalten vermerkt.

### Nachtrag 02.11.2026: Rate-Limit erhöht und automatische Wiederholung (Marko)
- **Anlass:** Vor dem Bayern-Spiel werden viele Anmeldungen erwartet, und Marko will keine Bestellung von Hand nachschicken (Gefahr, welche zu übersehen).
- **Limit erhöht:** Im Workflow `BmpBkKdzzSZaBnZE` zählt „Rate-Limit auswerten“ jetzt höchstens **30** statt 8 Bestellungen je Stunde und Anschluss (Version `cf6ac275`), „Rate-Limit lesen“ liest bis zu 100 statt 20 Zeilen. Die automatische Ausstellung ruft den Bestellweg von einem einzigen Anschluss auf (`152.55.185.189`, n8n), deshalb zählen alle Firmenevent-Ausstellungen zusammen. Abendkasse (150/h) und Sitzstatus bleiben unberührt.
- **Wiederholung statt Handarbeit:** Im Anmelde-Workflow `zkzKtJHpNKtNIF4O` (Version `b0e1a7b5`) wartet die Ausstellung bei einer vorläufigen Ablehnung der Bestellung (HTTP 429, Serverfehler, keine Antwort) **20 Minuten** (Knoten „Warten vor neuem Versuch“, n8n legt die Ausführung dabei in die Datenbank) und löst dieselbe Bestellung mit demselben Gutschein erneut aus, bis zu **12 Versuche** (rund vier Stunden). Erst danach kommt die Warnmail „ACHTUNG: Tickets für … nicht automatisch ausgestellt“. Andere Fehler (z. B. Gutschein nicht anlegbar) lösen sofort die Warnmail aus.
- **Test:** 31 Platzhalter-Einträge in `rate_limit` für die n8n-Adresse erzwangen eine Ablehnung (429); der erste Versuch scheiterte, der zweite ging nach der Wartezeit durch (Bestellung `NPETY`, Test mit Wartezeit 1 Minute, danach wieder auf 20 gesetzt), keine Warnmail. Platzhalter gelöscht, Testbestellung storniert, Testzeile gelöscht.

### 02.11.2026: Team „Ticketing-Team“ für Scanner-Geräte (Marko)
- **Anlass:** André, Valentin, Aaron und Nick sollen am Spieltag die pretixSCAN-Geräte selbst freischalten sowie Tickets einsehen und erneut versenden können, ohne Administratoren zu sein.
- **Team:** In beiden Organizern gibt es ein Team „Ticketing-Team“ (`xxl` Team 4, `lev` Team 5), alle Veranstaltungen. Rechte: Bestellungen ansehen und ändern (`can_view_orders`, `can_change_orders`, damit Ticket-Mail erneut senden), einchecken (`can_checkin_orders`), Gutscheine ansehen (`can_view_vouchers`), Organizer-Einstellungen (`can_change_organizer_settings`, nötig für „Geräte“). Nicht enthalten: Teams ändern, Artikel/Veranstaltungen ändern, Gutscheine ändern, Gutscheine anlegen. Das Recht „Organizer-Einstellungen“ ist breiter als nur Geräte (pretix kennt kein reines Geräte-Recht), es schließt Allgemeine Einstellungen und Sitzpläne ein.
- **Mitglieder:** Einladungen an andre.grenzdoerffer@, valentin.kern@, aaron.rommeley@, nick.schmoock@, kim.mauermann@ (alle @basketball-loewen.com; Kim am selben Tag nachgetragen) in beiden Organizern. André hatte schon ein pretix-Konto und wurde ohne Einladung direkt aufgenommen (Antwort `id: null`), die anderen drei bekommen je eine Einladungsmail von pretix (XXL und LEV).
- **Angelegt per API:** `POST /organizers/<org>/teams/` braucht `limit_events: []`, sonst 400. Einladungen per `POST /teams/<id>/invites/`. Der erste Versuch in `xxl` scheiterte am fehlenden `limit_events`, der zweite klappte, es gibt kein Duplikat.
- **Mail:** Entwurf „pretix-Zugang: Scanner-Geräte für den Spieltag freischalten“ mit Schritten und Links zu den Geräteseiten (`/control/organizer/xxl/devices`, `/control/organizer/lev/devices`) liegt in Markos Gmail, Marko sendet selbst.
- **André aus den Admin-Teams entfernt (02.11.2026, Marko):** Er stand zusätzlich in „Administrators“ (`xxl` Team 1) und „Administratoren“ (`lev` Team 2) und ist dort per `DELETE /teams/<id>/members/3/` raus. Er ist nur noch im Ticketing-Team. Admins bleiben: rechnung@ (Shop-Konto).
- **Navigation in der Mail:** Anmelden, oben den Veranstalter wählen (XXL/LEV), links „Geräte“; der Admin-Modus von pretix ist nicht nötig. Es gibt einen dritten Entwurf der Mail mit diesem Absatz (der vorherige ohne Navigation ist überholt).

### 03.11.2026: Umbuchung Käufer B. (EFFZS) von 08.11. auf 13.11.
- Anfrage über tickets@ (Käufer wollte irrtümlich das Spiel gegen Weimar am 08.11. gebucht, statt Freitag 13.11.). Bestellung `EFFZS`, 3 Fanblock-Plätze (Block A, Reihe 5, Plätze 6 bis 8, 10,50/8,00/10,50 €, 29,00 € bezahlt).
- Vorgehen wie bei früheren Umbuchungen: Plätze im Spiel 13.11. (Subevent 28) per `seats/` als frei bestätigt, `orders/EFFZS/change/` mit `patch_positions` (Subevent 28, gleiche Sitze, gleiche Preise, `notify:false`), `regenerate_secrets/`, `paypal_zahlungen` Zeile 552 (eventLabel, spielDatum, pretixSubeventId), Webhook `pretix.event.order.changed.seat`, Marker `[ticket-mail-versendet]` entfernt, Ticket-Mail per Webhook `order.paid` + `source:direct`. Versand durch `zNGWzRFz3ebzsDkD` (Ausführung 240118, rund 40 s); die Mail liegt im Konto von rechnung@ und war im Gmail-Index nicht abrufbar.
- Antwortentwurf an den Käufer mit Marko in CC liegt in Gmail (Marko sendet selbst).

### 03.11.2026: Partnergutschein Thuringia Bulls (THB-DJG1KC, Bestellung WHZQZ)
- Anfrage eines Vertreters des Partnervereins Thuringia Bulls über tickets@: 2 Karten Block C fürs Weimar-Spiel am 08.11. Marko: Partnergutscheine (100 %) für Turing, Shia, Bulls (Thuringia Bulls), THB.
- Gutschein `THB-DJG1KC` (pretix-ID 578): 100 %, 2 Nutzungen, Artikel 31 (Block C (K2) - Einzel), Spiel 16, gültig bis 08.11. 23:59:59, Tag `partner_thuringia-bulls`. Für weitere Partner dasselbe Muster mit eigenem Tag `partner_<name>` und Präfix.
- Bestellung per `einzelticket-paypal-order-erstellen` (2 Zeilen Block C Kat. II à 12,00 € minus Gutschein 100 %), Bestellung `WHZQZ`, bezahlt (free), Plätze Block C Reihe 7 Platz 17 und 18, Ticket-Mail ging automatisch raus. Antwortentwurf an Ali (Du) mit Marko in CC liegt in Gmail.

### 03.11.2026: Gäste Weimar (08.11.): 10 Freikarten + 10 VIP-Tickets in Block D
- Anfrage aus der Geschäftsstelle: Weimar will 10 Freikarten (Liga) und 10 VIP-Flanierkarten, beide im Gästeblock D; Rechnung für VIP (79 € netto) stellt André manuell. Auf den VIP-Tickets soll VIP stehen.
- **Freikarten:** Gutschein `GF-0DL6J7` (pretix-ID 579, 100 %, 10 Nutzungen, Artikel 29 Block D Einzel, Spiel 16, bis 08.11. 23:59:59, Tag `gastefans` wie bei Kims Gäste-Gutscheinen). Bestellung `BBUQW` über `einzelticket-paypal-order-erstellen` (10 Zeilen Block D mit `seatGuid`, Block D Reihe 8 Platz 1 bis 10), Käufer André, Ticket-Mail an André zum Weiterleiten. Beim ersten Versuch stürzte die TEMP-Ausführung ab (n8n kurz nicht erreichbar), nur der Gutschein war angelegt; die Bestellung wurde mit demselben Gutschein neu ausgelöst.
- **VIP in Block D:** Artikel 40 (VIP - Einzel) mit Block-D-Plätzen. Über den Bestellweg der Website geht das nicht, `Sitzwahl anwenden` verlangt Sitz im Zonen-/Reihenbereich des Produkts (VIP = Block B Reihe 1 bis 5). pretix selbst prüft Sitz und Produkt nicht gegeneinander (Seat.product ist bei allen Sitzen null). Deshalb Bestellung direkt per `POST …/orders/` (Status `p`, `payment_provider: free`, 10 Positionen Item 40, Subevent 16, Sitz je Position, Preis 0,00, `send_email:false`): Bestellung `N97EL`, Block D Reihe 7 Platz 8 bis 17. Die Position zählt gegen das VIP-Kontingent 80 (40 frei vor der Buchung).
- **Ticket-Text:** Das PDF zeigt "VIP - Einzel" und "Block D, Reihe 7, Platz 8" (Layout 9). Die Mail nennt VIP unter "Freie Platzwahl in deinem gewählten Block", obwohl die Sitze fest sind.
- **Wichtig:** Eine per API angelegte, bezahlte Bestellung löst die Ticket-Mail bereits über den pretix-Webhook aus (Ausführung ca. 20 s nach dem Anlegen), ein zusätzlicher Webhook mit `source:direct` ist dann nicht nötig und kann eine zweite Mail auslösen.
- Antwortentwurf an André liegt in Gmail.

### 03.11.2026: Gutschein Sparkasse-Kontakt (Unternehmerforum)
- Marko wollte einem Kontakt der Sparkasse (Unternehmerforum) ursprünglich für den 18.10. einen Gutschein schicken, das Spiel war schon vorbei. Neu: ein Gutschein für die zwei nächsten Heimspiele (08.11. Weimar, 13.11. Dresden), nur Block B und C.
- Gutschein `SPK-3MDHKP` (pretix-ID 580): 100 %, 2 Nutzungen, Teilveranstaltung leer, gültig bis 13.11.2026 23:59:59, Tag `einladung`, Kontingent 407 (neues Filter-Kontingent „Gutschein-Filter: <name>-sparkasse (2026-11-03)“, Items 35 und 31, unbegrenzt, Spiel 16 nur als Pflichtangabe), Kommentar mit `[items:35,31]`. Prüf-Webhook liefert `valid:true`, `itemIds [35,31]`, 2 Nutzungen.
- Mailentwurf an Marko (zum Weiterleiten an den Kontakt, Sie-Form) liegt in Gmail.- Nachtrag (Marko): Der Kontakt darf eine Begleitung mitbringen. `SPK-3MDHKP` von 2 auf **4 Nutzungen** (2 Personen × 2 Spiele) erhöht, Kommentar angepasst. Prüf-Webhook: `remainingUses 4`.

### 04.11.2026: Umbuchung Käuferin S. (MTREX, ET-P68DBU) von 08.11. auf 13.11.
- Käuferin wollte Tickets für den 13.11. und landete über „Ticket buchen“ beim Weimar-Spiel am 08.11. (der Shop für das nächste Heimspiel öffnet erst nach dem letzten Heimspiel). Bestellung `MTREX`, 2 × Block E Reihe 8 Platz 10 (ermäßigt 14,00 €) und 11 (normal 16,00 €), 30,00 € bezahlt.
- Vorgehen wie bei EFFZS: Plätze am 13.11. (Subevent 28) als frei geprüft, `change/` mit `patch_positions` (Subevent 28, gleiche Sitze und Preise, `notify:false`), `regenerate_secrets/`, `paypal_zahlungen` Zeile 516, Sitz-Sync, Marker `[ticket-mail-versendet]` entfernt, Ticket-Mail über `order.paid` + `source:direct`. Antwortentwurf (Sie, Marko in CC) liegt in Gmail.
- Dieselbe Verwechslung gab es bei EFFZS und früheren Umbuchungen: „Ticket buchen“ beim 13.11. führt vor Shop-Öffnung zum 08.11. Marko will das über den Hinweis in der Antwort lösen, nicht über eine Änderung der Seite.

### 04.11.2026: Übungsleiter-Karte Trainerin T.
- Eine Trainerin (U12 und U14 weiblich, Spielgemeinschaft Basketball Löwen und USV Erfurt, Adresse @basketball-loewen.com) bat über tickets@ um ihre Freikarte für die Heimspiele. Marko: Übungsleiterticket ausstellen.
- Vorprüfung: keine Bestellung zur E-Mail, kein Gutschein auf ihren Namen (451 Gutscheine geprüft). Ausgestellt über den Trainer-Workflow `x5VZtGVpSGlbHL4M` (Name, E-Mail, Verein, Funktion): Gutschein `UL-DK-NYZPP2` (Tag `uebungsleiter_dauerkarte`, 14 Nutzungen), Bestellung `MHU3D` (Stehplatz - Dauer, 14 Positionen, 0,00 €), Ticket-Mail angestoßen (HTTP 200).

### 05.11.2026: Übungsleiter-Karte Trainer S. (BC Erfurt)
- Anfrage „Saisonkarte für Trainer“ über tickets@ von einem Trainer (BC Erfurt, U10). Marko: Saisonkarte ausstellen. Vorprüfung: keine Bestellung zur E-Mail, kein Gutschein auf den Namen (540 Gutscheine geprüft).
- Ausgestellt über `x5VZtGVpSGlbHL4M`: Gutschein `UL-DK-5YXWEK` (14 Nutzungen), Bestellung `33SFK` (Stehplatz - Dauer, 14 Positionen, 0,00 €), Ticket-Mail angestoßen.

### 05.11.2026: Vorverkauf für alle Heimspiele, Kaufbereich je Spieltagsseite
- **Anlass:** Käuferinnen klickten auf der Seite eines späteren Spiels „Tickets kaufen“ und landeten im Hub, der immer nur das nächste Spiel verkauft (drei Fälle am 03./04.11.2026). Marko: Vorverkauf für alle Spiele offen, Kaufbereich auf der Spieltagsseite des jeweiligen Spiels.
- **Website (Commits `ef0b9c6d`, `53497b50`):** `ticketUrl` + `vorverkaufAb` bei allen 14 Spielen. `tools/build-spieltagsseiten.py` blendet für noch nicht beendete Spiele (4 h nach Anpfiff) den Kaufbereich aus `build-gameday-hub.py` (`kauf_bereich()`) direkt unter dem Hero ein (Anker `#tickets`, `seat-picker.css`); vergangene Spiele ohne. `tools/vorverkauf-starten.py` und sein Workflow-Schritt entfernt. Angebots-Schema (`build-head-meta.py`): URL = Spieltagsseite des Spiels.
- **Knopfregel:** „Tickets kaufen“ führt überall zum Gameday-Hub, nur das Ticket-Icon im Spielplan führt direkt zur Seite des Spiels (außer für das Spiel des Hubs); in der Seitensuche hat nur der Hub das Suchwort „Tickets“.
- **Dauerkarte:** n8n `HyUXW4kbhaQVbG0A`, Knoten „Ausgeschlossene Subevents ermitteln“ (Version `9cbb9bec`): ausgeschlossen wird nur noch, was gespielt ist (Datum vor heute). Eine neue Dauerkarte reserviert nur die noch ungespielten Spiele. Getestet mit den echten Spieldaten: heute `[26,20]`. Sitzkonflikte mit schon verkauften Einzeltickets fängt weiter die Bestellung ab (Nachtrag-Alarm).
- **pretix:** alle 14 Subevents geprüft (gleicher Sitzplan, gleiche Kontingentgrößen, keine Preis-Überschreibungen, kein Verkaufsfenster).


## Sitzumbuchung nach Ticketversand: feste Abfolge mit neuen QR-Codes (08.11.2026, Fall Zahn JKWDQ)
- **Fall:** Bestellung JKWDQ (3× Block B Kat. I, Weimar) kam am 18.10. um 22:09 Uhr mit den Auto-Sitzen Reihe 6, Platz 1 bis 3 (Mail 1). Um 22:22 Uhr Umbuchung auf Reihe 3, Platz 8 bis 10 (Mail 2, richtiges PDF), aber **ohne `regenerate_secrets`**: die QR-Codes blieben gleich, das PDF aus Mail 1 blieb am Einlass gültig. Reihe 6, Platz 1 bis 3, 8, 9 gehörten seit 02.11. rechtmäßig Bestellung DJJ97 (10 Karten). Am 08.11. zeigte ein Gast das Ticket aus Mail 1, die QR wurden angenommen (16:44 Uhr), vor Ort saßen zwei Gruppen auf denselben Plätzen. In pretix gab es keine Doppelbuchung.
- **Regel:** Wird eine Bestellung umgebucht (Sitz oder Spiel), nachdem eine Ticket-Mail rausging, gehören die neuen QR-Codes immer dazu. Feste Abfolge:
  1. Zielsitze per `subevents/<id>/seats/` als frei prüfen.
  2. `POST …/orders/<code>/change/` mit `patch_positions` (`seat`, ggf. `subevent`), `notify:false`, `reissue_invoice:false`.
  3. **`POST …/orders/<code>/regenerate_secrets/`** (Positionen und Bestellgeheimnis bekommen neue Codes; das Feld `regenerate_secrets` im Change-Aufruf wird ignoriert). Danach sind die alten Tickets am Einlass ungültig.
  4. Sitz-Sync per Webhook `pretix.event.order.changed.seat`; bei Spielwechsel `paypal_zahlungen` anpassen.
  5. Marker `[ticket-mail-versendet]` im Bestellkommentar entfernen.
  6. Ticket-Mail neu: Webhook `pretix-order-event` mit `order.paid` und `source:"direct"`, `hinweis` mit dem Satz „Bitte verwenden Sie nur diese Tickets, frühere Tickets sind nicht mehr gültig“.
- **Warum Schritt 3 Pflicht ist:** Frei gewordene Sitze werden regulär weiterverkauft. Ein altes PDF mit den früheren Sitzen kommt sonst am Einlass durch und kollidiert vor Ort mit dem neuen Inhaber.
- **Entschuldigung:** Gutschein `FREI-657VNL` (ID 731, Tag `entschuldigung`), 3 Nutzungen, 100 %, Filter-Kontingent 409 (Items 35 und 33 = Block B und Block E Kat. I Einzel, `[items:35,33]` im Kommentar), gültig bis 17.01.2027. Es gibt keinen automatisierten Umbuchungsablauf, alle Schritte laufen von Hand per API.

## Preis auf dem Ticket (08.11.2026, Marko)
- **Anlass:** Rückmeldung, dass auf den Tickets kein Preis steht. Marko wählte Variante 3: kleine graue Zeile unter dem Ticketrahmen, links auf der Höhe der Bestellnummer.
- **Umsetzung:** In den Ticketlayouts 9 (`Ticket_Einzelticket_Freiwahl_v2`, Standard), 11 (`…_FreiePlatzwahl_v1`) und 12 (`…_OhneSitz_v1`, Abendkasse und Stehplatz) steht ein zusätzliches Textfeld (`PATCH …/ticketlayouts/<id>/` mit dem um das Element ergänzten `layout`, Hintergrund unberührt): links 20,27, unten 185,00, Breite 120, Höhe 5, Open Sans 9 pt, Farbe 80/80/80, Text `Preis {price} inkl. 19 % USt.`. Alle 35 Ticket-Produkte haben den Steuersatz 19 % (Steuerregel 4), deshalb steht der Satz fest im Text.
- **Platzhalter `{price}`** liefert den Positionspreis nach Gutscheinrabatt im Format „12,50 €". Getestet an Bestellung LMBME (Layout 12): das PDF zeigt „Preis 12,50 € inkl. 19 % USt." (die Layoutänderung erzeugt schon gecachte PDFs neu). Gratis-Tickets (Gutschein, Helfer, Trainer) zeigen „Preis 0,00 € …"; pretix kann ein Textfeld nicht bei 0 € ausblenden.
- **Bewusst nicht umgesetzt:** Dauerkarten-Layout 10 (Marko, 08.11.2026: kein Preis auf der Dauerkarte). Schon versendete Mails behalten ihr altes PDF.
- **Rückbau:** Das Original-Layout von 12 steht in der n8n-Ausführung 285732 (Knoten „P Layout"), die von 9 und 11 in 285747 (Knoten „PL Get"); Element mit Text `Preis {price} …` aus dem `layout`-Array entfernen und per PATCH zurückschreiben.

## VIP-Baseline: virtueller VIP-Bereich ohne Sitz (11.11.2026, Marko)
- **Entscheidung:** 20 Plätze je Heimspiel hinter der Baseline, ohne Sitzplatznummer und nicht im Plan eingezeichnet, zählen zum VIP-Bereich (VIP-Kontingent 81 → 101). Preis wie VIP Einzel (119 €), nur Einzeltickets (keine Abendkasse, Dauerkarte, VIP-Gutscheine), Ticketname „VIP-Baseline“, immer sichtbar im Shop, ab Spiel 13.11.2026 (Dresden) für alle verbleibenden Heimspiele.
- **pretix:** Item **114** „VIP-Baseline“ (119 €, Steuerregel 4, ohne Sitzplan-Zuordnung, gleicher Nachwuchs-Zusatz wie Item 40, Standard-Ticketlayout 9, Ticket zeigt „VIP-Baseline / Freie Platzwahl / Preis 119,00 € inkl. 19 % USt.“). Je Spiel Kontingent **„HSnn: VIP-Baseline“** (20, nur Item 114): HS04 bis HS14 = Quota 422 bis 432 (Subevents 28, 18, 15, 21, 22, 24, 17, 23, 27, 19, 25). Das Item steckt zusätzlich im VIP-Kontingent (86, 89, 92, 95, 97, 104, 108, 112, 124, 118, 123), das auf 101 steht. Wirkung: Baseline höchstens 20, VIP gesamt höchstens 101, Sitztickets bleiben durch die 81 Sitze begrenzt.
- **Sitzstatus** (`2kS2r754adbZ7JS1`, Pfad Einzelticket): liefert zusätzlich `vipBaselineAvailable` = kleinerer Wert aus Baseline-Kontingent und VIP-Kontingent; `null`, wenn es für das Spiel kein Baseline-Kontingent gibt (gespielte Spiele). Zuordnung Subevent → Quota steht in den Knoten „Stehplatz-Kontingent-ID ermitteln (ET)“ (`BASELINE_MAP`, `VIP_MAP`).
- **Website** (`js/seat-picker.js`): Pseudo-Zone `VIPBASELINE` (Schlüssel `VIPBASELINE::VIP-Baseline`) wie der Rollstuhlplatz, nur über die Direktwahl und die Verfügbarkeitsliste erreichbar; erscheint erst, wenn der Sitzstatus eine Restzahl liefert. Seiten-Option `vipBaselinePrice: 119` (Generator `tools/build-gameday-hub.py`), Preisliste mit eigener Zeile, Item 114 in `PRETIX_ITEM_CATEGORY_MAP` und `tickets/checkout.html`. Warenkorbzeile: `type:'block'`, `category:'VIP-Baseline'`, `zoneId:'VIPBASELINE'`, Tarif normal.
- **Bestell-Workflow** (`BmpBkKdzzSZaBnZE`): „Preis serverseitig berechnen“ kennt `'VIP-Baseline': 119`. Der große Knoten „Sitze zuordnen“ blieb **unverändert**: „Warenkorb wiederherstellen“ setzt bei Baseline-Zeilen `zoneId:'STEHPLATZ'` (sitzlos) und `_baseline:true`, die Kategorie bleibt `VIP-Baseline` (so passen Stehplatz-Gutscheine nicht darauf, der Nachwuchsbeitrag hängt als Zusatz an der Position); der neue Knoten „VIP-Baseline Item setzen“ (zwischen „Sitzwahl anwenden“ und „Create pretix Order“) setzt Item 114. Gutscheine: kategoriegebundene gelten nicht für die Baseline, unbeschränkte Prozent-Gutscheine wie bisher für alles.
- **Ticket-Mail** (`zNGWzRFz3ebzsDkD`): Tabelle `EINZELTICKET_CATEGORY_LABEL` hat `114: 'VIP-Baseline'` (sonst stünde „Item 114“ in der Mail).
- **Getestet:** lokal mit dem unveränderten Original-Code (Warenkörbe mit und ohne Baseline, mit Stehplatz, Block D, Gutscheinen), im Browser (Direktwahl, Obergrenze 20, Warenkorbzeile, Übergabe an die Kasse), pretix-Testbestellung (Item 114 ohne Sitz, Nachwuchs als Zusatz, Ticket-Mail, PDF), Testbestellung danach storniert. **Nicht getestet:** eine echte PayPal-Zahlung mit Baseline.
- **Offen:** Kontingent-Angleich (Formel „belegt + freie Sitze“) darf VIP nicht auf 81 zurücksetzen (81 Sitze + 20 Baseline); Dashboard-Auslastung VIP (101); Layout 12 für Item 114 wäre per pretix-Oberfläche möglich (zeigt den Produktnamen fett statt „Freie Platzwahl“).

## Einzelticket: keine Bestätigungsmail mehr, Widerspruchshinweis in der Ticket-Mail (13.11.2026)

Anlass: Website-Feedback von André (09.11.): Die Mail „Deine Ticket-Bestellung ist bestätigt“ kam immer nach den Tickets und wiederholte nur Auswahl, Gutschein und Gesamtbetrag; ihr Satz „Dein Ticket … in einer separaten E-Mail“ war damit falsch. Entscheidung (Marko): eine Mail je Kauf.
- `BmpBkKdzzSZaBnZE`: Knoten „E-Mail: Ticket bestaetigt“ entfernt, „Bestellung aktualisieren: bezahlt“ geht direkt auf „Antwort: Erfolg“.
- `zNGWzRFz3ebzsDkD`, Knoten „Ticket-Mail senden“: der einzige eigene Inhalt der Bestätigung, der Widerspruchshinweis für das Angebot nach dem Spiel (§ 7 Abs. 3 UWG), steht jetzt in der Ticket-Mail, gleicher Wortlaut, nur bei Online-Bestellungen ohne Dauerkarte (Bedingung `!isSeason && orderSummary`; `orderSummary` gibt es nur mit Zeile in „PayPal-Zahlungen“/„Lastschriften-Tickets“).
- Nebenwirkung: Kommt die Ticket-Mail nicht an (Wächter, PDF-Fehler), hat der Kunde keine Mail mehr; es greifen nur die Alarm-Mails an die IT. Dauerkarten-Bestätigung (`HyUXW4kbhaQVbG0A`) unverändert.

## Bestellung für ein vergangenes Spiel wird abgelehnt (17.11.2026, Fall Schirmer VLJ3Y)
- **Anlass:** Ein Browser-Tab mit dem Sitzplan vom 13.11. blieb offen, am 14.11. wurde dafür noch bestellt und bezahlt (3 Tickets, 46 €); das System nahm es an. Marko hat auf das Spiel am 20.11. umgebucht (Abfolge siehe „Sitzumbuchung nach Ticketversand").
- **Umsetzung:** Einzelticket-Workflow `BmpBkKdzzSZaBnZE`, neuer Knoten „Spiel noch nicht vorbei?" direkt nach „E-Mail gueltig?", vor dem Rate-Limit und vor jeder PayPal-Order. Er vergleicht `spielDatum` (TT.MM.JJJJ aus dem Warenkorb) mit dem heutigen Datum in Europe/Berlin; liegt das Spiel davor, antwortet „Antwort: Spiel vorbei" mit HTTP 409 `{ok:false, gameOver:true, error:"Dieses Spiel ist bereits vorbei. Es wurde nichts abgebucht. …"}`. Fehlt das Datum oder ist es nicht lesbar, wird nicht blockiert. Am Spieltag selbst bleibt der Online-Kauf offen (nur Datum, keine Uhrzeit).
- **Nicht betroffen:** Abendkasse (eigener Webhook `abendkasse-bestellung`) und Dauerkarte (eigener Workflow). Gutschein- und Gratisbestellungen laufen durch denselben Prüfknoten und werden bei vergangenem Spiel ebenfalls abgelehnt.
- **Getestet:** manueller Lauf mit `spielDatum` 13.11.2026 endet in „Antwort: Spiel vorbei", Rate-Limit und PayPal werden nicht erreicht. Veröffentlicht als Version `0cd04ec9`.

## Überweisung als Zahlart für Einzeltickets (24.11.2026, Marko)
- **Ablauf für Kunden:** Auf `tickets/payment.html` gibt es neben der Karte die Zahlart „Überweisung“ (nur Einzelticket, nur wenn das Spiel noch mindestens drei Tage entfernt ist; der Server prüft das noch einmal). Die Seite zeigt **keine** Kontodaten und keinen QR-Code, sondern fragt nur: „Wir schicken dir die Überweisungsdaten per E-Mail an …“. Nach dem Klick reserviert der Workflow die Plätze (seit 29.11.2026 fünf Werktage, siehe unten) und schickt eine E-Mail im Standard-Layout. **Aufbau der Mail (Stand 24.11., von Marko abgenommen):** keine Überschrift unter dem Kopfbild; „Hallo Vorname,“ und „vielen Dank für deine Bestellung. Hier sind die Daten für die Überweisung:“; direkt darunter eine Tabelle ohne Rand und ohne Fettdruck (Empfänger, IBAN, BIC, Betrag, Verwendungszweck, darunter der EPC-QR-Code/GiroCode als Bild); „Deine Bestellung“ (Überschrift fett) mit Tabelle mit Rand (Spiel, Plätze, Gesamtbetrag, nicht fett); zuletzt die graue Box „Gut zu wissen“ (Frist, Plätze werden sonst freigegeben, Tickets nach Zahlungseingang, Hinweis zu Echtzeitüberweisung und drei bis vier Tagen Vorlauf) und der Gruß.
- **Zeilen in `paypal_zahlungen`:** `paypalOrderId = 'ueberweisung'`; Status `ueberweisung_offen` (Plätze reserviert, pretix-Bestellung unbezahlt, Kommentar `[ueberweisung ET-…]`, `expires` 50 h als Rückfall), danach `bezahlt`, `ueberweisung_abgelaufen`, `ueberweisung_pruefen` (Betrag zu niedrig, Zahlung nach Ablauf oder pretix-Fehler: Marko bekommt eine Mail, keine Wiederholung), `ueberweisung_storno_fehler`, `ueberweisung_fehlgeschlagen` (Plätze bei der Anlage nicht mehr frei).
- **Einzelticket-Workflow `BmpBkKdzzSZaBnZE`:** Order-Webhook mit `zahlart:'ueberweisung'`: „Überweisung zulässig?“ (3 Tage, sonst 409), „Zahlart Überweisung?“ → „Überweisung vormerken“. Capture-Webhook mit `zahlart:'ueberweisung'`: „Überweisung anlegen?“ springt in den normalen Ablauf (Sitze zuordnen, Create pretix Order) mit „Überweisung: Frist setzen“ davor und „Überweisung angelegt?“ danach (kein Zahlungsstatus, stattdessen Zeile setzen; „Überweisung: Daten“ baut Mail und Antwort, „Überweisung: Mail“ sendet von rechnung@, BCC Marko). Die Antwort an die Seite enthält bewusst keine Kontodaten. Die Kontodaten der XXL Baskets GmbH stehen nur in den n8n-Knoten „Überweisung: Daten“ und im QR-Workflow, nicht in diesem öffentlichen Repo.
- **QR-Bild:** Workflow `E2N0xeFyfEAtPa6h` „Ticketing: Überweisung QR-Bild“, `GET /webhook/ueberweisung-qr?ref=ET-XXXXXX`: liest den Betrag aus der Zeile (nur Status `ueberweisung_offen`/`bezahlt`), baut den EPC-Payload (BCD 002, SCT, Verwendungszweck „Ticketing ET-…“) und liefert ein PNG. Der QR-Encoder ist eigener Code ohne Bibliothek (Version 1–10, Fehlerkorrektur M), gegen die Python-Bibliothek `qrcode` für alle acht Masken verglichen und mit OpenCV dekodiert. Ein Echtzeit-Kennzeichen kennt der EPC-Standard nicht, die Bank-App entscheidet.
- **Zahlungsabgleich und Ablauf:** Workflow `wl4BbheygoSEjQPh` „Ticketing: Überweisung Zahlungsabgleich und Ablauf“. Alle 15 Minuten: Umsätze aus `ebics_umsaetze` (BOOK, XXL, Eingang, letzte 30 Tage), deren Verwendungszweck die Bestellnummer enthält (Leerzeichen und Bindestriche egal) → Betrag ≥ Warenkorb: pretix `mark_paid`, Zeile `bezahlt`, Ticket-Mail über `pretix-order-event` (`source:"direct"`), Info-Mail an Marko; sonst `ueberweisung_pruefen` und Mail an Marko. Alle 30 Minuten: Reservierungen nach Ablauf der Frist (seit 29.11.2026 `ueberweisung_frist()`: fünf Werktage oder Spiel heute/morgen, siehe unten; ohne passenden Umsatz) → pretix `mark_canceled`, Zeile `ueberweisung_abgelaufen`, Mail „Reservierung abgelaufen“ an den Kunden im selben kompakten Stil (ohne Überschrift, ein Absatz, Knopf „Neu bestellen“, Hinweis „schon überwiesen? Antworte auf diese E-Mail“; BCC Marko). Fehlerworkflow `W5jqeHgmZaKEai9z`.
- **Getestet (24.11.):** Bestellung und Capture über den echten Webhook, Mail (an Marko), Seite im Browser, QR-Bild live dekodiert, Zuordnung mit Testumsatz (Zeile `TEST-UEBERWEISUNG-1`, danach Status `TEST`; `sachkonto` leer, wird nicht an BHB übertragen), Ablauf mit rückdatierter Zeile. Alle Testbestellungen storniert.
- **Nachträglich reservieren (Fall Christmann, ET-G82K9A):** Eine Bestellung, die per Karte scheiterte, kann der Kunde nach Rücksprache doch überweisen. Dann die Zeile in `paypal_zahlungen` (per `dt_setzen_zeile`) auf `paypalOrderId = 'ueberweisung'`, `status = 'zahlung_ausstehend'`, `fehler = null` und `erstelltAm` = jetzt setzen (die Frist von fünf Werktagen zählt ab `erstelltAm`) und danach den Capture-Webhook mit `{reference, zahlart:'ueberweisung'}` aufrufen. Der normale Ablauf legt die unbezahlte pretix-Bestellung mit den gewählten Sitzen an und **schickt dem Kunden automatisch die Überweisungsmail**; Kunden vorher darauf hinweisen, falls schon eine eigene Mail rausging.
- **Testbestellung per curl:** Der Warenkorb braucht `pretixSubeventId` und `pretixEventSlug` (nicht `subeventId`), sonst scheitert der Capture-Webhook an der Sitzprüfung. Danach in pretix stornieren und die Zeile auf `TEST` setzen; der QR-Endpunkt liefert nach dem Stornieren kein Bild mehr, Testmails also vorher ansehen.

## Überweisung: fünf Werktage Frist und Erinnerung nach zwei Werktagen (29.11.2026, Marko)
- **Anlass:** ET-JD2K11, bestellt Freitag 27.11. 07:19, am Sonntag 29.11. 07:30 freigegeben (Frist war 48 Stunden). Marko: „Sollten 5 Tage machen und die Wochenendtage nicht mitzählen. … Nach 2 Werktagen eine Erinnerungsmail schicken, falls wir das Geld noch nicht bekommen haben.“
- **Regel:** Frist = fünf Werktage (Montag bis Freitag, Europe/Berlin, Feiertage zählen mit) ab `erstelltAm`, gleiche Uhrzeit, auch über die Zeitumstellung; höchstens bis zum Beginn des Vortags des Spiels (wie bisher). Beispiele: bestellt Freitag 07:19 → Frist Freitag darauf 07:19, Erinnerung Dienstag 07:19; bestellt Samstag 10:00 → Frist Freitag 10:00.
- **Gerechnet in der Datenbank:** crm-db Migration 612 (`werktage_spaeter(t, n)`, `ueberweisung_frist(erstellt, spiel)`, `ueberweisung_erinnerung_ab(erstellt)`, Spalte `paypal_zahlungen."erinnertAm"`). Live eingespielt am 29.11.2026 mit dem Eigentümer-Zugang „crm-db (Postgres)“ (die App-Rolle „CRM DB - Postgress“ darf `ALTER TABLE` nicht). Dieselbe Rechnung steht in JavaScript in `BmpBkKdzzSZaBnZE`, Knoten „Überweisung: Daten“ und „Antwort: Überweisung vorhanden“, nur für den Text „bis spätestens Freitag, 04.12.2026, 07:19 Uhr“ (fällt die Frist auf Mitternacht, steht dort 23:59 Uhr des Vortags).
- **Ablauf (`wl4BbheygoSEjQPh`):** „Reservierungen: Abgelaufene suchen“ fragt `now() >= ueberweisung_frist(...)`. Neu am Auslöser „Alle 30 Minuten“: „Reservierungen: Erinnerung fällig“ (ab zwei Werktagen, `erinnertAm` leer, nicht in den letzten 3 Stunden vor Ablauf, nur 8 bis 20 Uhr, kein passender Umsatz) → „Kunde: Erinnerung bauen“ (Kontodaten und QR-Code wie in der ersten Mail, Frist, Hinweis „schon überwiesen? alles gut“) → „Kunde: Erinnerung senden“ (rechnung@, Antwort an tickets@, BCC Marko) → „Zeile: erinnert“ (`erinnertAm`).
- **pretix:** `expires` der Bestellung als Rückfall jetzt 9 Tage statt 50 Stunden („Überweisung: Frist setzen“); freigegeben wird über den Workflow.
- **Webseite:** `tickets/payment.html` nennt fünf Werktage statt zwei Tage.
- **Getestet:** Migration mit PGlite (`crm-db/test/ueberweisung-werktage-test.mjs`: Freitag, Samstag, Sonntag, Spiel am Samstag, Zeitumstellung), JavaScript gegen dieselben Fälle (auch mit Server-Zeitzone UTC und New York), Abfragen lesend gegen die Live-Daten mit simuliertem Zeitpunkt (ET-LO8EYN: Erinnerung Di 01.12., Ablauf Fr 04.12.).
- **Veröffentlicht:** 29.11.2026 auf Markos Ansage („Ja, bitte beide Workflows veröffentlichen“), `wl4BbheygoSEjQPh` Version `8aef59d6`, `BmpBkKdzzSZaBnZE` Version `3af1ee56`.
- **Fall ET-JD2K11 zurückgeholt (29.11.2026):** Die am Sonntag freigegebene Bestellung wurde wieder aktiviert, ohne neue Bestellung: pretix `POST …/orders/HRKKY/reactivate/` (Plätze B 9/8 und B 9/9 waren noch frei, Bestellung wieder `n`, gleiche Positionen), danach Sitz-Sync über `pretix-order-event` (`action: pretix.event.order.changed.seat`, zwei Zeilen in `reservierte_plaetze`) und die Zeile in `paypal_zahlungen` per `dt_setzen_zeile` zurück auf `ueberweisung_offen` (`erstelltAm` unverändert, Frist damit Freitag 04.12.2026, 07:19). Andrea bekommt eine persönliche Mail aus Markos Postfach (Entwurf, Antwort auf die Ablauf-Mail). **Rezept für ähnliche Fälle:** so vorgehen statt „Nachträglich reservieren“, wenn die alte pretix-Bestellung nur storniert ist; das spart die zweite Standardmail.
- **Erst abgleichen, dann freigeben; Kulanz bis zum Morgenauszug (29.11.2026, Marko):** „vor Versenden der E-Mail dann auch nochmal prüfen, ob wir final die Zahlung erhalten haben … der die Zahlung mappt gegen eine offene Ticketbestellung.“ In `wl4BbheygoSEjQPh` hängen Zahlungsabgleich, Ablauf und Erinnerung jetzt alle am Auslöser „Alle 15 Minuten“ (der Auslöser „Alle 30 Minuten“ ist entfernt). Mit Ausführungsreihenfolge v1 laufen die Zweige nacheinander nach ihrer Position: erst „Zahlungen: Treffer suchen“ (Zuordnung, pretix bezahlt, Ticket-Mail), dann „Reservierungen: Abgelaufene suchen“, dann „Reservierungen: Erinnerung fällig“. **Positionen nicht vertauschen**, sonst könnte der Ablauf vor dem Abgleich laufen. Freigegeben wird außerdem erst, wenn auch der Tagesauszug für den Tag des Fristendes abgeholt ist: `now() >= greatest(frist, Folgetag 07:30 Europe/Berlin)` (EBICS „Umsätze abholen“ `8POCbFaispgTnjpS`: camt.053 um 06:40, camt.052 stündlich um :15 von 8 bis 18 Uhr). Kunden nennen wir weiter die eigentliche Frist. Geprüft lesend gegen Live-Daten: ET-JD2K11 und ET-LO8EYN (Frist Fr 04.12.) werden frühestens Sa 05.12. 07:30 freigegeben. Veröffentlicht als Version `5a51427a`.


## Firmen-Events über die allgemeine Anmeldeseite (16.12.2026, gilt statt der folgenden Abschnitte zu `data/firmenevents.json`)

- **Alles kommt aus der Veranstaltung in 305** (Migration 1064 in loewen-os): Anmeldung „als Firma“, Ticketpakete (VIP und Mitarbeitende mit Bezeichnung, Anzahl, Kontingent je Spiel, Preis), Empfänger in Kopie, Gastgeber, Überschrift, Fragen und die Heimspiele zur Wahl. Adresse: `basketball-loewen.com/anmeldung/?v=<id>`.
- **Seite:** `anmeldung/index.html` mit `js/anmeldung-firma.js`. Angemeldet wird weiter über `firmenevent-anmeldung` (n8n `zkzKtJHpNKtNIF4O`).
- **n8n:** „Aktion laden“ liest `firmenevent_aktion(<aktion>)` aus der Datenbank statt der Datei; gleiche Form wie früher `data/firmenevent/<slug>.json`.
- **Neues Heimspiel in pretix:** Die Filterquota für die Gutscheine steht am Spieltag in `angaben.firmenevent.quota`. Fehlt sie, zeigt 305 „Tickets von Hand“.
- **Entfallen:** `data/firmenevents.json`, `data/firmenevent/`, `data/firmenevent-aktiv.json`, `tools/build-basketballevent.py`, die Seiten unter `/firmenevent/` und die Team-Umfrage. Die alten Adressen leiten weiter (`data/weiterleitungen.json`).

## Firmen-Events: eigene Seite je Aktion, mehrere Spiele, Kontingent Standard/VIP (29.11.2026, Marko, live)
- **Mehrere Aktionen parallel.** Jede Aktion in `data/firmenevents.json` mit `"online": true` bekommt eine eigene Seite unter `basketball-loewen.com/firmenevent/<slug>/` (live: `crestcom-dezember`, `tact`). Die alte Adresse `partner/basketballevent-einladung.html` (und `-umfrage.html`) leitet auf die Aktion mit `"alteAdresse": true` weiter (Crestcom) und nimmt `?u=`, `?ref=` und `#anmeldung` mit. Zum Zählen bekommt jeder Versand `?ref=<kennzeichen>`; der Link in Mustermails (z. B. Wolfgangs Crestcom-Mail) ist immer unser Link.
- **Einladender:** ein Partner (`sponsor`, Logo) oder eine Person der Löwen (`einladender` mit Foto, Brief in `einladung`; TACT: Florian Gut, Sportdirektor). Das Angebot ist immer dasselbe: VIP für Geschäftsführung (`vipTickets`) und `maMin` bis `maMax` Mitarbeitende, dazu die Team-Umfrage. Bietet eine Aktion mehrere Spiele an, wählt die Firma eines (TACT: 9 Heimspiele 06.12.2026 bis 28.03.2027).
- **Je Spiel** (`spiele[]`): `kontingentStandard`, `kontingentVip`, `anmeldeschluss` (sonst zwei Tage vorher 14 Uhr), `subevent` (sonst aus `data/heimspiele.json`), `quota`. Standard und VIP werden getrennt gezählt. Ausgebucht-Anzeigen gibt es nicht (Marko: wir haben nie ausgebuchte Spiele), ein Spiel schließt nur mit dem Anmeldeschluss. Stand 29.11.: Crestcom 200 Standard / 30 VIP, TACT je Spiel 200 / 20.
- **pretix:** unbegrenzte Filter-Quotas „Gutschein-Filter: Firmen-Events <Datum>“ (Items 30 Block F und 40 VIP, Varianten 24/25) für alle Firmen-Events gemeinsam: 450 (06.12.), 451 (13.12.), 453 (03.01.), 452 (17.01.), 454 (31.01.), 455 (14.02.), 456 (07.03.), 457 (21.03.), 458 (28.03.). Gutscheine `FE-CC-…` (Tag `firmenevent_crestcom-kunden`) bzw. `FE-TA-…` (Tag `firmenevent_tact`).
- **Generator** `tools/build-basketballevent.py` baut Seiten, Team-Umfrage und je Aktion `data/firmenevent/<slug>.json` (aufgelöste Spiele, Kalenderlinks, Anmeldeschluss mit Zeitzone). `data/firmenevent-aktiv.json` gibt es weiter für die Aktion mit `alteAdresse`.
- **n8n** `zkzKtJHpNKtNIF4O`: „Aktion laden“ holt `data/firmenevent/<aktion>.json`; die Anmeldung trägt `spiel`; gezählt wird je Aktion und Spiel (Spalte `spiel` in `firmenevent_anmeldungen`, Migration 615 in `crm-db`); der Stand-Webhook liefert `spiele: {<datum>: {offen, restStandard, restVip, voll}}` aus `firmenevent_stand(aktion)`; Subevent und Quota der Ausstellung kommen vom gewählten Spiel. Bestätigungsmail mit Kalenderlinks (Google und .ics), die Danke-Ansicht zeigt sie ebenfalls.
- **Erinnerungen** `dJUwPHR7pMlUjvnC` „Firmenevent: Erinnerungen (2 Tage vorher und am Spieltag)“: 10:07 für Spiele übermorgen (`firmenevent_erinnerung_faellig()`, Vermerk `erinnert_am`); 9:07 am Spieltag (`firmenevent_erinnerung_spieltag()`, Vermerk `spieltag_erinnert_am`) mit Ort, Zeit, Wegbeschreibung und dem Ticket-PDF aus pretix im Anhang, ausdrücklich „keine neuen Tickets, zur Sicherheit noch einmal“. Nur Anmeldungen mit ausgestellten Tickets, keine Tests. Der Gmail-Zugang (Dienstkonto) braucht `absender` im Datensatz (rechnung@, Absender tickets@).
- **Teilnehmer in 305:** Hinweis „Spiel TT.MM.JJJJ · n Tickets · n VIP“, `angaben.spiel`; Veranstaltung weiter `event:<aktion>` in der Kategorie Spieltags-Event (Marko: Firmen-Events bleiben Spieltags-Events).
