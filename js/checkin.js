/* Check-in per QR-Code, ein Skript für alle Aushänge (Marko 13.12.2026, Migrationen 989, 1001, 1002 in loewen-os).
   Seite setzt <script src="/js/checkin.js" data-modus="helfer|gast">. ?k=<Aushang-Code>, ?h=<persönlicher Code>.
   Helfer: Termin wählen, wenn mehrere; Unbekannte werden spontane Helfer (nur Name).
   Gäste: 305 sucht in allen Gästelisten von heute; Unbekannte werden spontane Gäste (Name Pflicht, E-Mail und Telefon freiwillig).
   Gerätecode im localStorage nur nach Klick auf „Auf diesem Handy merken“ (Datenschutzerklärung Abschnitt 12), gleich für beide Modi.
   Helfer (Idee 352, Migration 1031): nach dem Einchecken und bei erkannter Person „Heute für dich“ mit Spieltagsleitung (aus der Helferplanung, mit Telefon),
   Erste Hilfe, Notruf, Link zum Unfallformular und dem Hinweis auf das Sicherheitstraining, solange es in dieser Saison fehlt. */
(function () {
  var API = 'https://ticketing.basketball-loewen.com/webhook/helfen-checkin';
  var SPEICHER = 'loewen_helfer_checkin';
  var ich = document.currentScript, MODUS = ich && ich.getAttribute('data-modus') === 'gast' ? 'gast' : 'helfer', GAST = MODUS === 'gast';
  var q = new URLSearchParams(location.search);
  var K = (q.get('k') || '').replace(/[^0-9a-f]/g, ''), H = (q.get('h') || '').replace(/[^0-9a-f]/g, '');
  var el = document.getElementById('inhalt'), V = '', INFO = null, LETZT = {};
  var T = GAST
    ? { ohneK: 'Bitte scanne den QR-Code am Eingang.', wahl: 'Zu welcher Veranstaltung kommst du?', danke: 'Willkommen', liste: ' Du stehst heute auf der Gästeliste:' }
    : { ohneK: 'Bitte scanne den QR-Code am Aushang.', wahl: 'Wo hilfst du heute?', danke: 'Danke', liste: ' Du bist heute eingetragen für:' };
  function e(x) { return String(x == null ? '' : x).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function gemerkt() { try { return localStorage.getItem(SPEICHER) || ''; } catch (x) { return ''; } }
  function merken(t) { try { localStorage.setItem(SPEICHER, t); return true; } catch (x) { return false; } }
  function vergessen() { try { localStorage.removeItem(SPEICHER); } catch (x) {} }
  function post(b) {
    b.k = K; if (GAST) b.modus = 'gast'; if (H) b.h = H; var t = gemerkt(); if (t && !b.vorname) b.t = t; if (V && !GAST) b.v = V;
    return fetch(API, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) })
      .then(function (r) { return r.json(); })
      .catch(function () { return { ok: false, meldung: 'Keine Verbindung. Bitte versuche es gleich noch einmal.' }; });
  }
  var KOPF = '<h1 class="mitte">Kurz <em>einchecken</em>.</h1>';   // nur die Überschrift, mittig (Marko 13.12.2026)
  function laden() { el.innerHTML = '<p class="unter">Einen Moment …</p>'; }
  function meldung(m) { el.innerHTML = KOPF + '<p class="fehler">' + e(m) + '</p>'; }
  function termin(x) { return x && !GAST ? '<div class="termin"><b>' + e(x.titel) + '</b>' + (x.beginn ? '<br>ab ' + e(x.beginn) + ' Uhr' : '') + (x.ort ? '<br>' + e(x.ort) : '') + '</div>' : ''; }
  function aktTermin() { var l = (INFO && INFO.termine) || []; for (var i = 0; i < l.length; i++) if (String(l[i].v) === String(V)) return l[i]; return l.length === 1 ? l[0] : null; }
  function zeit(a) { return a.zeit_von ? ' ab ' + e(a.zeit_von) + (a.zeit_bis ? '–' + e(a.zeit_bis) : '') + ' Uhr' : ''; }
  // Einträge: Helfer = Aufgaben (titel, zeit), Gäste = Listen (titel der Veranstaltung, liste)
  function eintraege(l) {
    return l && l.length ? '<ul class="aufg">' + l.map(function (x) {
      return GAST ? '<li><b>' + e(x.titel) + '</b><br>' + e(x.liste) + (x.eingecheckt_um ? ' · eingecheckt ' + e(x.eingecheckt_um) + ' Uhr' : '') + '</li>' : '<li><b>' + e(x.titel) + '</b>' + zeit(x) + '</li>';
    }).join('') + '</ul>' : '';
  }
  function feld(id, name, label, typ, ac, frei) {
    return '<div class="feld"><label for="' + id + '">' + label + (frei ? ' <span class="frei">(freiwillig)</span>' : '') + '</label><input id="' + id + '" name="' + name + '" type="' + typ + '" autocomplete="' + ac + '"'
      + (frei ? '' : ' required') + ' maxlength="' + (typ === 'email' ? 120 : typ === 'tel' ? 30 : 80) + '"' + (typ === 'email' ? ' inputmode="email"' : '') + '></div>';
  }
  // „Heute für dich“ (nur Helfer): r = Antwort mit leitung, saison, training_am
  function sicherheit(r) {
    if (GAST || !r || !r.saison) return '';
    var lt = (r.leitung || []).map(function (x) {
      var tel = String(x.telefon || '').replace(/[^0-9+]/g, '');
      return '<div class="leitung"><b>' + e(x.name) + '</b>' + (tel ? '<a class="tel" href="tel:' + e(tel) + '">' + e(x.telefon) + '</a>' : '') + '</div>';
    }).join('');
    var m = /^(\d{2})\/(\d{2})$/.exec(r.saison), saison = m ? '20' + m[1] + '/' + m[2] : r.saison;
    var qs = H ? '?h=' + H : '';
    return '<div class="heute-fuer-dich"><p class="label">Heute für dich</p>'
      + (lt ? '<p class="klein">Spieltagsleitung</p>' + lt : '<p class="klein">Spieltagsleitung: frag am Eingang nach.</p>')
      + '<dl class="heute"><div><dt>Erste Hilfe, Defibrillator</dt><dd>Hallenwart, Untergeschoss</dd></div><div><dt>Notruf</dt><dd><a href="tel:112">112</a></dd></div></dl>'
      + '<p class="hinweis">Kinder dabei? Sie stehen unter deiner Aufsicht und brauchen keinen eigenen Check-in.</p>'
      + '<a class="knopf zweit" href="/fans/ehrenamt/helfen/unfall/?k=' + e(K) + (V ? '&amp;v=' + e(V) : '') + (H ? '&amp;h=' + e(H) : '') + '">Unfall melden</a></div>'
      + (r.training_am ? '' : '<div class="training-fehlt"><p><b>Sicherheitstraining ' + e(saison) + ' fehlt noch.</b> Einmal pro Saison, rund 8 Minuten.</p>'
        + '<a class="knopf" href="/fans/ehrenamt/helfen/sicher/' + qs + '">Jetzt machen</a></div>');
  }
  function knoepfeWahl(l, fn) {
    el.innerHTML = KOPF + '<p><b>' + T.wahl + '</b></p><div class="wahl">' + l.map(function (x) {
      return '<button class="knopf zweit" type="button" data-v="' + e(x.v) + '">' + e(x.titel) + (x.beginn ? ' · ab ' + e(x.beginn) + ' Uhr' : '') + '</button>'; }).join('') + '</div>';
    el.querySelectorAll('[data-v]').forEach(function (b) { b.addEventListener('click', function () { fn(b.getAttribute('data-v')); }); });
  }

  function start() {
    if (!K) { meldung(T.ohneK); return; }
    post({ fn: 'info' }).then(function (r) {
      INFO = r;
      if (!r.ok) { meldung(r.meldung || 'Das hat gerade nicht geklappt.'); return; }
      if (!r.termine || !r.termine.length) { meldung(r.meldung); return; }
      if (!GAST) {
        if (r.v) V = String(r.v);
        if (!V) { knoepfeWahl(r.termine, function (v) { V = v; laden(); post({ fn: 'info' }).then(function (r2) { INFO = Object.assign({}, INFO, r2); if (r2.ich) erkannt(r2.ich); else formular('', ''); }); }); return; }
      }
      if (r.ich) erkannt(r.ich); else formular('', '');
    });
  }
  function erkannt(ich) {
    var l = (GAST ? ich.listen : ich.aufgaben) || [];
    var schon = GAST ? l.length && l.every(function (x) { return x.eingecheckt_um; }) : l.some(function (a) { return a.eingecheckt_um; });
    el.innerHTML = KOPF + termin(aktTermin()) + '<p>Hallo <b>' + e(ich.vorname) + '</b>!' + (l.length ? T.liste : '') + '</p>' + eintraege(l)
      + (schon ? '<p class="gemerkt">Du bist schon eingecheckt.</p>' : '<button class="knopf" type="button" id="los">Einchecken</button>')
      + '<p class="hinweis">Nicht ' + e(ich.vorname) + '? <button class="link" type="button" id="anders">Anderen Namen eingeben</button></p>'
      + (schon ? sicherheit(INFO) : '');
    var los = document.getElementById('los'); if (los) los.addEventListener('click', function () { los.disabled = true; einchecken({}); });
    document.getElementById('anders').addEventListener('click', function () { vergessen(); H = ''; formular('', ''); });
  }
  function formular(fehler, fokus) {
    var felder = ['vn', 'nn'].concat(GAST ? ['em', 'te'] : []);
    el.innerHTML = KOPF + termin(aktTermin()) + (fehler ? '<p class="fehler">' + e(fehler) + '</p>' : '')
      + '<form id="f" novalidate>' + feld('vn', 'vorname', 'Vorname', 'text', 'given-name') + feld('nn', 'nachname', 'Nachname', 'text', 'family-name')
      + (GAST ? feld('em', 'email', 'E-Mail', 'email', 'email', true) + feld('te', 'telefon', 'Telefon', 'tel', 'tel', true) : '')
      + '<div class="versteckt" aria-hidden="true"><label for="ws">Website</label><input id="ws" name="website" tabindex="-1" autocomplete="off"></div>'
      + '<button class="knopf" type="submit" id="los">Einchecken</button></form>';
    felder.forEach(function (k) { if (LETZT[k]) document.getElementById(k).value = LETZT[k]; });
    document.getElementById(fokus || 'vn').focus();
    document.getElementById('f').addEventListener('submit', function (ev) {
      ev.preventDefault();
      felder.forEach(function (k) { LETZT[k] = document.getElementById(k).value.trim(); });
      if (!LETZT.vn || !LETZT.nn) { formular('Bitte Vor- und Nachnamen eingeben.', LETZT.vn ? 'nn' : 'vn'); return; }
      document.getElementById('los').disabled = true;
      var b = { vorname: LETZT.vn, nachname: LETZT.nn, website: document.getElementById('ws').value };
      if (GAST) { b.email = LETZT.em; b.telefon = LETZT.te; }
      einchecken(b);
    });
  }
  function einchecken(b) {
    b.fn = 'einchecken';
    post(Object.assign({}, b)).then(function (r) {
      if (!r.ok) {
        if (GAST && r.waehlen && r.termine && r.termine.length) { knoepfeWahl(r.termine, function (v) { b.v = v; laden(); einchecken(b); }); return; }
        if (b.vorname || r.name_fehlt) formular(r.meldung, r.feld === 'email' ? 'em' : r.feld === 'telefon' ? 'te' : 'vn'); else meldung(r.meldung);
        return;
      }
      var um = ''; if (!GAST) (r.aufgaben || []).forEach(function (a) { if (a.eingecheckt_um && !um) um = a.eingecheckt_um; });
      var text = GAST
        ? (r.spontan ? eintraege(r.listen) + '<p>Du stehst heute nicht auf der Gästeliste. Wir haben dich eingetragen – bitte zeig diese Seite kurz am Eingang.</p>' : eintraege(r.listen))
          + (r.auch_helfer && r.auch_helfer.length ? '<p class="hinweis">Auch als Helfer eingecheckt: ' + e(r.auch_helfer.join(', ')) + '.</p>' : '')
        : termin(aktTermin()) + (r.angemeldet ? eintraege((r.aufgaben || []).filter(function (a) { return !a.spontan; }))
          : '<p>Du stehst heute nicht im Plan. Wir haben dich als spontane Hilfe eingetragen – sag bitte kurz der Schichtleitung Bescheid.</p>')
          + (r.auch_gast && r.auch_gast.length ? '<p class="hinweis">Auch auf der Gästeliste eingecheckt: ' + e(r.auch_gast.join(', ')) + '.</p>' : '');
      el.innerHTML = '<div class="mitte"><div class="ok" aria-hidden="true">✓</div><h1>' + T.danke + ', <em>' + e(r.vorname) + '</em>!</h1>'
        + '<p class="unter">Du bist eingecheckt' + (um ? ' (' + e(um) + ' Uhr)' : '') + '.</p></div>' + text + sicherheit(r)
        + (r.t ? '<button class="knopf zweit" type="button" id="merk">Auf diesem Handy merken</button><p class="hinweis">Dann reicht beim nächsten Mal ein Tipp. '
          + 'Die Seite legt dafür einen zufälligen Code im Browser ab (<a href="/datenschutz.html#helfer-checkin">Datenschutz</a>).</p>' : '');
      var m = document.getElementById('merk');
      if (m) m.addEventListener('click', function () { var ok = merken(r.t); m.outerHTML = '<p class="gemerkt">' + (ok ? 'Gemerkt. Beim nächsten Mal reicht ein Tipp.' : 'Dein Browser erlaubt das leider nicht.') + '</p>'; });
    });
  }
  start();
})();
