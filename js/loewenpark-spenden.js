/* Spendenaktion CATL Löwenpark (Briefing Valentin Kern, November 2026).
   Liest data/loewenpark-wunschliste.json (Wünsche in fester Reihenfolge, von Hand bzw. aus 305 gepflegt)
   und data/loewenpark-spendenstand.json (Summe, Anzahl, Spender mit Zustimmung zur Nennung; schreibt n8n).
   Eine Spende ist nie an einen Wunsch gebunden: der Stand hakt die Wünsche in der Reihenfolge der Liste ab (nach Wichtigkeit).
   Seite:   #ls-stand, #ls-liste, #ls-spender, #ls-zweck, Knöpfe [data-ls-kopieren], [data-ls-paypal]
   Teaser:  #ls-teaser (Löwenpark-Seite) zeigt Balken und die nächsten offenen Wünsche. */
(function () {
  var PAYPAL_BUSINESS_ID = '2NYCEWVGCGCF2';
  var BEREICH_ICON = { halle: 'volleyball', kueche: 'cooking-pot', fitness: 'dumbbell', lernraum: 'book-open', kabinen: 'shirt' };
  // Platzhalter für das Icon-Bündel (tools/build-lucide-icons.py sucht data-lucide="…" in allen Dateien):
  // <i data-lucide="volleyball"></i> <i data-lucide="cooking-pot"></i> <i data-lucide="dumbbell"></i> <i data-lucide="book-open"></i> <i data-lucide="shirt"></i> <i data-lucide="circle-check"></i>

  function euro(n) { return Number(n || 0).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' €'; }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function datum(iso) { var d = iso ? new Date(iso) : null; return d && !isNaN(d) ? d.toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' }) : ''; }
  // Zahl der Spenderinnen und Spender (n8n zählt jede Person einmal); anzahlSpenden aus dem Briefing gilt als Rückfall
  function anzahl(stand) { return Number(stand.anzahlSpender != null ? stand.anzahlSpender : stand.anzahlSpenden || 0); }
  /* Einstieg mit Abschnitt (#wunschliste, z. B. QR-Code auf den Gerüstplanen): Parkettwand und Spendenstand
     kommen erst danach und schieben die Seite nach unten. Deshalb am Abschnitt bleiben, bis jemand selbst scrollt. */
  (function () {
    var ziel = location.hash.length > 1 && document.getElementById(location.hash.slice(1));
    if (!ziel || !window.ResizeObserver) return;
    var hin = function () { ziel.scrollIntoView({ behavior: 'instant', block: 'start' }); };
    var beob = new ResizeObserver(hin), ende = function () { beob.disconnect(); };
    beob.observe(document.body);
    ['wheel', 'touchstart', 'pointerdown', 'keydown'].forEach(function (e) { window.addEventListener(e, ende, { once: true, passive: true }); });
    setTimeout(ende, 8000);
  })();

  function laden(url) { return fetch(url, { cache: 'no-cache' }).then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); }); }
  function icons() { if (window.lucide && window.lucide.createIcons) window.lucide.createIcons(); }

  // Statuslogik (Marko 02.12.2026): die Gesamtsumme hakt die Wünsche in der Reihenfolge der Wunschliste ab
  // (nach Wichtigkeit sortiert). Gedeckt = finanziert, alles andere bleibt „Offen“;
  // anteil zeigt nur beim nächsten Wunsch, wie viel bis zum Abhaken fehlt.
  function verteilen(wuensche, gesamt) {
    var rest = gesamt;
    return wuensche.map(function (x, pos) {
      var w = Object.assign({}, x, { nr: pos + 1 });
      if (rest >= w.betrag) { w.status = 'finanziert'; w.anteil = 1; rest -= w.betrag; }
      else { w.status = 'offen'; w.anteil = rest > 0 ? rest / w.betrag : 0; rest = 0; }
      return w;
    });
  }

  function balken(gesamt, ziel, label) {
    var p = ziel > 0 ? Math.min(100, gesamt / ziel * 100) : 0;
    return '<div class="ls-balken" role="progressbar" aria-valuemin="0" aria-valuemax="' + ziel + '" aria-valuenow="' + gesamt + '" aria-label="' + esc(label) + '">' +
      '<span style="width:' + p.toFixed(1) + '%"></span></div>';
  }

  function standHtml(daten, liste) {
    var ziel = daten.liste.ziel, gesamt = daten.gesamt, erfuellt = liste.filter(function (w) { return w.status === 'finanziert'; }).length;
    var akt = datum(daten.stand.aktualisiert);
    return '<p class="ls-summe"><strong>' + euro(gesamt) + '</strong> <span>von ' + euro(ziel) + ' gesammelt</span></p>' +
      balken(gesamt, ziel, 'Spendenstand: ' + euro(gesamt) + ' von ' + euro(ziel)) +
      '<div class="ls-kennzahlen">' +
        '<div><strong>' + erfuellt + ' von ' + liste.length + '</strong><span>Wünschen erfüllt</span></div>' +
        '<div><strong>' + anzahl(daten.stand).toLocaleString('de-DE') + '</strong><span>Spenderinnen und Spender</span></div>' +
        '<div><strong>' + (ziel > 0 ? Math.floor(gesamt / ziel * 100) : 0) + ' %</strong><span>des Ziels</span></div>' +
      '</div>' +
      '<p class="ls-klein">' + (akt ? 'Stand: ' + akt + '. ' : '') + 'Überweisungen erscheinen nach Eingang auf unserem Konto, in der Regel nach ein bis drei Werktagen.</p>';
  }

  // Wunschliste als flache Liste in Finanzierungsreihenfolge (Marko 09.11.2026: besser fürs Handy als Kacheln)
  var KURZ = 8;   // so viele Zeilen zeigt die Liste, bevor „Alle Wünsche anzeigen“ kommt
  var LS = { filter: '', alle: false, daten: null, liste: null };

  function statusText(w) {
    return w.status === 'finanziert' ? '<span class="ls-status ls-status-ok"><i data-lucide="circle-check" class="icon-16"></i>Finanziert</span>'
      : '<span class="ls-status">Offen</span>';
  }
  function bild(w, klasse) {
    return w.bild ? '<img class="' + klasse + '" src="' + esc(w.bild) + '" width="400" height="300" alt="" loading="lazy" />'
      : '<span class="' + klasse + ' ls-bild-ersatz" aria-hidden="true"><i data-lucide="' + (BEREICH_ICON[w.bereich] || 'heart') + '" class="icon-20"></i></span>';
  }
  function bereichName(daten, id) { var b = daten.liste.bereiche.filter(function (x) { return x.id === id; })[0]; return b ? b.name : ''; }

  // Flache Liste: oben die fünf Bereiche als Filter mit eigenem Balken, dann der Wunsch, der gerade finanziert wird, dann alle Wünsche der Reihe nach
  function bereicheHtml(daten, liste) {
    return '<div class="ls-bereiche" role="group" aria-label="Nach Bereich filtern">' + daten.liste.bereiche.map(function (b) {
      var eigene = liste.filter(function (w) { return w.bereich === b.id; });
      var summe = eigene.reduce(function (s, w) { return s + w.betrag; }, 0);
      var gedeckt = eigene.reduce(function (s, w) { return s + (w.status === 'finanziert' ? w.betrag : 0); }, 0);
      var fertig = eigene.filter(function (w) { return w.status === 'finanziert'; }).length;
      var aktiv = LS.filter === b.id;
      return '<button type="button" class="ls-bereich-knopf' + (aktiv ? ' is-active' : '') + '" data-ls-filter="' + b.id + '" aria-pressed="' + aktiv + '">' +
        '<span class="ls-bk-name">' + esc(b.name) + '</span><span class="ls-bk-zahl">' + fertig + ' von ' + eigene.length + ' erfüllt · ' + euro(summe) + '</span>' +
        balken(gedeckt, summe, b.name + ': ' + fertig + ' von ' + eigene.length + ' Wünschen erfüllt') + '</button>';
    }).join('') + '</div>';
  }
  // Spendenstand in der grünen Box über der Liste (Marko 02.12.2026: statt „Als Nächstes erfüllen wir“; der eigene Abschnitt „Spendenstand“ entfällt)
  function standBoxHtml(daten, liste) {
    return '<div class="ls-naechster ls-stand-box" aria-live="polite"><span class="eyebrow">Spendenstand</span>' + standHtml(daten, liste) + '</div>';
  }
  function zeileHtml(daten, w) {
    return '<li class="ls-zeile ls-' + w.status + '" data-status="' + w.status + '">' +
      '<span class="ls-zeile-nr" aria-hidden="true">' + (w.status === 'finanziert' ? '<i data-lucide="check" class="icon-16"></i>' : w.nr) + '</span>' +
      bild(w, 'ls-zeile-bild') +
      '<span class="ls-zeile-text"><span class="ls-wunsch-name">' + esc(w.bezeichnung) + '</span><span class="ls-zeile-bereich">' + esc(bereichName(daten, w.bereich)) + '</span></span>' +
      '<span class="ls-zeile-rechts"><span class="ls-wunsch-betrag">' + euro(w.betrag) + '</span>' + statusText(w) + '</span></li>';
  }
  function flachHtml(daten, liste) {
    var sicht = LS.filter ? liste.filter(function (w) { return w.bereich === LS.filter; }) : liste;
    var kurz = !LS.alle && !LS.filter && sicht.length > KURZ;
    // gekürzt: erfüllte Wünsche bis auf den letzten ausblenden, damit die offenen oben stehen
    var start = 0;
    if (kurz) { var erster = sicht.findIndex(function (w) { return w.status !== 'finanziert'; }); start = Math.max(0, (erster < 0 ? sicht.length : erster) - 1); }
    var zeigen = kurz ? sicht.slice(start, start + KURZ) : sicht;
    return '<ol class="ls-flach">' + (kurz && start > 0 ? '<li class="ls-zeile ls-zusammen" data-ls-alle role="button" tabindex="0"><span class="ls-zeile-nr" aria-hidden="true"><i data-lucide="check" class="icon-16"></i></span><span class="ls-zeile-text"><span class="ls-wunsch-name">' + start + ' ' + (start === 1 ? 'Wunsch' : 'Wünsche') + ' schon erfüllt</span></span></li>' : '') +
      zeigen.map(function (w) { return zeileHtml(daten, w); }).join('') + '</ol>' +
      (kurz ? '<button type="button" class="btn btn-ghost btn-sm ls-mehr" data-ls-alle>Alle ' + sicht.length + ' Wünsche anzeigen</button>' : '') +
      (LS.filter ? '<button type="button" class="btn-link ls-mehr" data-ls-filter="">Alle Bereiche zeigen</button>' : '');
  }
  function listeHtml(daten, liste) {
    return bereicheHtml(daten, liste) + standBoxHtml(daten, liste) + flachHtml(daten, liste);
  }
  function listeZeichnen() {
    var el = document.getElementById('ls-liste');
    if (!el || !LS.daten) return;
    el.innerHTML = listeHtml(LS.daten, LS.liste);
    icons();
  }

  function spenderHtml(stand) {
    var namen = (stand.spender || []).filter(function (s) { return s && s.name; });
    var anonym = Math.max(0, anzahl(stand) - namen.length);
    if (!namen.length && !anonym) return '<p class="t-body-sm ls-leer">Hier stehen bald die Namen aller, die mitmachen und genannt werden möchten.</p>';
    return (namen.length ? '<ul class="ls-namen">' + namen.map(function (s) { return '<li>' + esc(s.name) + '</li>'; }).join('') + '</ul>' : '') +
      (anonym ? '<p class="t-body-sm ls-anonym">' + (namen.length ? 'und ' : '') + anonym.toLocaleString('de-DE') + ' ' + (anonym === 1 ? 'Spenderin oder Spender' : 'Spenderinnen und Spender') + ', die nicht genannt werden möchten.</p>' : '');
  }

  // Teaser auf der Löwenpark-Seite: Stand (oder „gerade gestartet“) und die nächsten drei Wünsche mit Bild
  function teaserHtml(daten, liste) {
    var offen = liste.filter(function (w) { return w.status !== 'finanziert'; });
    var naechste = offen.slice(0, 3);
    var erfuellt = liste.length - offen.length;
    var kopf = daten.gesamt > 0
      ? '<p class="ls-summe"><strong>' + euro(daten.gesamt) + '</strong> <span>von ' + euro(daten.liste.ziel) + ' gesammelt · ' + erfuellt + ' von ' + liste.length + ' Wünschen erfüllt</span></p>' +
        balken(daten.gesamt, daten.liste.ziel, 'Spendenstand Einrichtung CATL Löwenpark')
      : '<p class="ls-summe"><strong>' + liste.length + ' Wünsche</strong> <span>für zusammen ' + euro(daten.liste.ziel) + '. Die Aktion ist gerade gestartet.</span></p>';
    return kopf + (naechste.length ? '<p class="ls-teaser-label">Als Nächstes auf der Liste</p><ul class="ls-teaser-wuensche">' + naechste.map(function (w) {
      return '<li data-status="' + w.status + '">' + bild(w, 'ls-teaser-bild') + '<span class="ls-wunsch-name">' + esc(w.bezeichnung) + '</span><span class="ls-wunsch-betrag">' + euro(w.betrag) + '</span></li>';
    }).join('') + '</ul>' : '');
  }

  // Verwendungszweck und PayPal-Zusatz: Stichwort LÖWENPARK, mit Zustimmung zur Nennung der gewünschte Name
  function zweck() {
    var sichtbar = document.querySelector('input[name="ls-sichtbar"]:checked');
    var name = document.getElementById('ls-anzeigename');
    var n = sichtbar && sichtbar.value === 'ja' && name ? name.value.replace(/\s+/g, ' ').trim().slice(0, 60) : '';
    return 'LÖWENPARK' + (n ? ' Name: ' + n : '');
  }
  function zweckZeigen() {
    var sichtbar = document.querySelector('input[name="ls-sichtbar"]:checked');
    var feld = document.getElementById('ls-name-feld');
    if (feld) feld.hidden = !(sichtbar && sichtbar.value === 'ja');
    var z = document.getElementById('ls-zweck');
    if (z) z.textContent = zweck();
  }
  function bedienung() {
    document.addEventListener('click', function (e) {
      var f = e.target.closest('[data-ls-filter]');
      if (f) { var id = f.getAttribute('data-ls-filter'); LS.filter = LS.filter === id ? '' : id; listeZeichnen(); return; }
      if (e.target.closest('[data-ls-alle]')) { LS.alle = true; listeZeichnen(); }
    });
    document.querySelectorAll('input[name="ls-sichtbar"]').forEach(function (r) { r.addEventListener('change', zweckZeigen); });
    var name = document.getElementById('ls-anzeigename');
    if (name) name.addEventListener('input', zweckZeigen);
    zweckZeigen();
    document.querySelectorAll('[data-ls-kopieren]').forEach(function (k) {
      k.addEventListener('click', function () {
        var quelle = document.getElementById(k.getAttribute('data-ls-kopieren'));
        var text = quelle ? quelle.textContent.replace(/\s+/g, k.getAttribute('data-ls-kopieren') === 'ls-iban' ? '' : ' ').trim() : '';
        var fertig = function () { var alt = k.getAttribute('data-label') || k.textContent; k.setAttribute('data-label', alt); k.textContent = 'Kopiert'; setTimeout(function () { k.textContent = alt; }, 1800); };
        if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(fertig, fertig); else fertig();
      });
    });
    var pp = document.querySelector('[data-ls-paypal]');
    if (pp) pp.addEventListener('click', function (e) {
      e.preventDefault();
      var url = 'https://www.paypal.com/donate?business=' + encodeURIComponent(PAYPAL_BUSINESS_ID) + '&currency_code=EUR' +
        '&item_name=' + encodeURIComponent('Spende Einrichtung CATL Löwenpark') + '&custom=' + encodeURIComponent(zweck());
      window.open(url, '_blank', 'noopener');
    });
  }

  function start() {
    bedienung();
    var ziele = { stand: document.getElementById('ls-stand'), liste: document.getElementById('ls-liste'), spender: document.getElementById('ls-spender'), teaser: document.getElementById('ls-teaser') };
    if (!ziele.stand && !ziele.liste && !ziele.teaser) return;
    Promise.all([laden('/data/loewenpark-wunschliste.json'), laden('/data/loewenpark-spendenstand.json').catch(function () { return null; })]).then(function (r) {
      var stand = r[1] || { summe: 0, anzahlSpender: 0, manuellerZuschlag: 0, spender: [] };
      var daten = { liste: r[0], stand: stand, gesamt: Number(stand.summe || 0) + Number(stand.manuellerZuschlag || 0) };
      var liste = verteilen(r[0].wuensche, daten.gesamt);
      if (ziele.stand) ziele.stand.innerHTML = standHtml(daten, liste);
      LS.daten = daten; LS.liste = liste;
      if (ziele.liste) listeZeichnen();
      if (ziele.spender) ziele.spender.innerHTML = spenderHtml(stand);
      if (ziele.teaser) ziele.teaser.innerHTML = teaserHtml(daten, liste);
      icons();
    }).catch(function () { /* Wunschliste fehlt: die statischen Texte der Seite bleiben stehen */ });
  }
  window.loewenparkSpendenVerteilen = verteilen;
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
