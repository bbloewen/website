/* Sicherheitstraining und Unfallmeldung für Helfer (Idee 352, Migration 1031 in loewen-os, Marko 15.12.2026).
   Seite setzt <script src="/js/sicherheit.js" data-seite="training|unfall">.
   Training: einmal pro Saison (01.07.–30.06.), 5 Schritte und 5 Quizfragen; erkannt wie beim Check-in (?h= persönlicher Code oder der gemerkte
   Gerätecode „loewen_helfer_checkin“), sonst Vor- und Nachname. Gespeichert in 305 unter Events › Helfer.
   Unfall: wie das Verbandbuch, Link aus dem Check-in (?k=<Aushang-Code>&v=<Termin>), gespeichert in 305 unter Events › Helfer › Unfallmeldungen. */
(function () {
  var API = 'https://ticketing.basketball-loewen.com/webhook/helfen-sicherheit';
  var SPEICHER = 'loewen_helfer_checkin';
  var SAMMELPLATZ = '';   // liefert Marko nach; leer: „nennt dir die Spieltagsleitung“
  var ich0 = document.currentScript, SEITE = ich0 && ich0.getAttribute('data-seite') === 'unfall' ? 'unfall' : 'training';
  var q = new URLSearchParams(location.search);
  var K = (q.get('k') || '').replace(/[^0-9a-f]/g, ''), H = (q.get('h') || '').replace(/[^0-9a-f]/g, ''), V = (q.get('v') || '').replace(/[^0-9]/g, '');
  var el = document.getElementById('inhalt'), INFO = null;
  function e(x) { return String(x == null ? '' : x).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function gemerkt() { try { return localStorage.getItem(SPEICHER) || ''; } catch (x) { return ''; } }
  function post(b) {
    if (H) b.h = H; var t = gemerkt(); if (t && !b.vorname) b.t = t; if (K) b.k = K;
    return fetch(API, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) })
      .then(function (r) { return r.json(); })
      .catch(function () { return { ok: false, meldung: 'Keine Verbindung. Bitte versuche es gleich noch einmal.' }; });
  }
  function oben() { try { window.scrollTo(0, 0); } catch (x) {} }
  function saisonLang(s) { var m = /^(\d{2})\/(\d{2})$/.exec(s || ''); return m ? { name: '20' + m[1] + '/' + m[2], bis: '30.06.20' + m[2] } : { name: s || '', bis: '' }; }
  function liste(l) { return '<ul class="regeln">' + l.map(function (x) { return '<li>' + x + '</li>'; }).join('') + '</ul>'; }
  var SAMMEL = SAMMELPLATZ ? e(SAMMELPLATZ) : 'nennt dir die Spieltagsleitung';

  // ---------- Training ----------
  var SCHRITTE = [
    { titel: 'Gut vorbereitet', dauer: '1 Min', label: 'Vor dem Einsatz', kopf: 'Gut <em>vorbereitet</em> kommen.', regeln: [
      'Feste, geschlossene Schuhe mit heller Sohle tragen, keine Sandalen.',
      'Beim Ankommen am Aushang per QR-Code einchecken, damit wir wissen, wer da ist.',
      'Deine Aufgabe und Uhrzeit stehen in der Einladung. Lies sie vorher kurz.',
      'Nicht fit oder verletzt? Sag Bescheid, wir finden eine andere Aufgabe.',
      'Kinder unter 16 helfen nur mit einem Elternteil, das die ganze Zeit die Aufsicht hat. Eingecheckt wird nur der Elternteil.'],
      hinweis: 'Wer am Tag die Spieltagsleitung hat, siehst du beim Einchecken, mit Telefonnummer.' },
    { titel: 'Auf- und Abbau', dauer: '2 Min', label: 'Auf- und Abbau', kopf: 'Schwer heißt: zu <em>zweit</em>.', regeln: [
      'Bänke, Tische und Banden mindestens zu zweit tragen.',
      'Aus den Knien heben, Rücken gerade, die Last nah am Körper.',
      'Notausgänge, Fluchtwege und Feuerlöscher immer frei lassen.',
      'Kabel abkleben oder mit Kabelbrücke sichern, damit niemand stolpert.',
      'Nie auf Stühle oder Bänke steigen, nur auf sichere Leitern.'],
      hinweis: 'Tribüne und Trennvorhang bedient der Hallenwart.' },
    { titel: 'Körbe sicher bewegen', dauer: '2 Min', label: 'Körbe', kopf: 'Körbe nur <em>gemeinsam</em> bewegen.', regeln: [
      'Mobile Körbe nur nach Einweisung und mit mindestens 4 Personen bewegen.',
      'Vor dem Schieben die Feststeller lösen, danach wieder feststellen und den Ballast prüfen.',
      'Wege und Notausgänge freihalten, langsam schieben, eine Person sagt an.'],
      hinweis: 'Nie unter dem Korb stehen, während er bewegt oder abgesenkt wird. Nicht an den Ring hängen.' },
    { titel: 'Community-Events', dauer: '1 Min', label: 'Community-Events', kopf: 'Freundlich und <em>aufmerksam</em>.', regeln: [
      'Bei Kindern nie allein in einem geschlossenen Raum bleiben, etwa Umkleide oder Lager.',
      'Fotos und Videos von Kindern nur nach Absprache mit der Spieltagsleitung.',
      'Ärger oder Streit? Ruhig bleiben, nicht selbst eingreifen, Spieltagsleitung holen.',
      'Beim Essen und Ausschank: Hände waschen, Lebensmittel nur mit Zange oder Handschuh.'],
      hinweis: 'Die Spieltagsleitung des Tages siehst du beim Einchecken, mit Telefonnummer.' },
    { titel: 'Wenn etwas passiert', dauer: '1 Min', label: 'Notfall', kopf: 'Ruhig bleiben, <em>Hilfe</em> holen.', regeln: [
      'Bei einer Verletzung Erste Hilfe leisten, so gut du kannst, und Bescheid geben.',
      'Notruf 112: Wo ist es? Was ist passiert? Wie viele Verletzte? Auf Rückfragen warten.',
      'Erste-Hilfe-Koffer und Defibrillator: beim Hallenwart im Untergeschoss.',
      'Muss die Halle geräumt werden: Gäste ruhig zu den Ausgängen leiten. Den Sammelplatz ' + SAMMEL + '.',
      'Jeden Unfall danach melden, auch kleine: mit dem Unfallformular, Link beim Einchecken.'],
      hinweis: 'Im Zweifel immer 112 rufen. Lieber einmal zu viel.' }
  ];
  var FRAGEN = [
    { f: 'Welche Schuhe trägst du beim Einsatz?', o: ['Sandalen oder Hausschuhe, Hauptsache bequem.', 'Feste, geschlossene Schuhe mit heller Sohle.', 'Egal, ich stehe ja nur am Rand.'], r: 1,
      gut: 'Feste Schuhe schützen beim Tragen und schonen den Hallenboden.', schlecht: 'Beim Auf- und Abbau brauchst du festes, geschlossenes Schuhwerk.' },
    { f: 'Beim Abbau steht ein Kind direkt neben dem mobilen Korb. Was tust du?', o: ['Schnell fertig schieben, das Kind geht schon zur Seite.', 'Sofort stoppen und das Kind freundlich aus dem Bereich bitten.', 'Laut rufen und weiterschieben.'], r: 1,
      gut: 'Erst stoppen, dann freundlich bitten. Sicherheit geht vor Tempo.', schlecht: 'Solange jemand im Bereich steht, wird der Korb nicht bewegt.' },
    { f: 'Ein Notausgang ist mit Bänken zugestellt. Was tust du?', o: ['Stehen lassen, ist ja nur für heute.', 'Ein Schild „Notausgang“ davorstellen.', 'Sofort frei räumen oder Bescheid geben.'], r: 2,
      gut: 'Notausgänge bleiben immer frei, auch nur für ein paar Minuten.', schlecht: 'Ein zugestellter Notausgang kann im Notfall Leben kosten.' },
    { f: 'Wie trägst du eine schwere Bande?', o: ['Zu zweit, aus den Knien, Rücken gerade.', 'Allein, wenn ich es schaffe.', 'Über den Boden ziehen.'], r: 0,
      gut: 'Schwer heißt immer: zu zweit.', schlecht: 'Schwere Teile trägst du nie allein und ziehst sie nicht über den Boden.' },
    { f: 'Jemand liegt bewusstlos in der Halle. Was zuerst?', o: ['Erst die Spieltagsleitung suchen.', '112 rufen und Erste Hilfe leisten.', 'Abwarten, ob die Person wieder aufwacht.'], r: 1,
      gut: 'Notruf 112 und Erste Hilfe zuerst, dann Bescheid geben.', schlecht: 'Bei Bewusstlosigkeit zählt jede Minute: sofort 112.' }
  ];
  var NAME = {};
  function fehlerSeite(m) { el.innerHTML = '<h1>Sicher <em>helfen</em>.</h1><p class="fehler">' + e(m) + '</p>'; }
  function trainingStart() {
    post({ fn: 'training_info' }).then(function (r) {
      INFO = r.ok ? r : { saison: '' };
      var s = saisonLang(INFO.saison);
      var h = '<p class="label">Helfer-Training</p><h1>Sicher <em>helfen</em>.</h1>';
      if (INFO.ich && INFO.training_am) h += '<p class="gemerkt">Hallo ' + e(INFO.ich.vorname) + ', du hast das Training für die Saison ' + e(s.name) + ' am ' + e(INFO.training_am) + ' gemacht. Du kannst es dir jederzeit noch einmal ansehen.</p>';
      else h += '<p class="unter">' + (INFO.ich ? 'Hallo ' + e(INFO.ich.vorname) + '! ' : '') + 'Schön, dass du dabei bist. In rund 8 Minuten weißt du, worauf es in der Halle ankommt.</p>';
      h += '<p class="label">6 kurze Schritte</p><ol class="schritte">' + SCHRITTE.map(function (x) { return '<li><span>' + e(x.titel) + '</span><span class="dauer">' + e(x.dauer) + '</span></li>'; }).join('') +
        '<li><span>Kurzes Quiz</span><span class="dauer">1 Min</span></li></ol>' +
        '<button class="knopf" type="button" id="los">' + (INFO.ich && INFO.training_am ? 'Noch einmal ansehen' : 'Training starten') + '</button>' +
        '<p class="hinweis">Einmal pro Saison. Danach erinnert dich der Check-in nicht mehr daran.</p>';
      el.innerHTML = h;
      document.getElementById('los').addEventListener('click', function () { schritt(0); });
    });
  }
  function schritt(i) {
    var x = SCHRITTE[i];
    el.innerHTML = '<p class="nr">Schritt ' + (i + 1) + ' von 6</p><div class="fortschritt" aria-hidden="true"><i style="width:' + Math.round((i + 1) / 6 * 100) + '%"></i></div>' +
      '<p class="label">' + e(x.label) + '</p><h1>' + x.kopf + '</h1>' + liste(x.regeln.map(e)) + (x.hinweis ? '<p class="hinweis-box">' + e(x.hinweis) + '</p>' : '') +
      '<div class="zeile"><button class="knopf zweit" type="button" id="zur">Zurück</button><button class="knopf" type="button" id="vor">Verstanden, weiter</button></div>';
    document.getElementById('zur').addEventListener('click', function () { if (i) schritt(i - 1); else trainingStart(); });
    document.getElementById('vor').addEventListener('click', function () { if (i < SCHRITTE.length - 1) schritt(i + 1); else frage(0); });
    oben();
  }
  function frage(i, wahl) {
    var F = FRAGEN[i], richtig = wahl === F.r, letzte = i === FRAGEN.length - 1;
    var h = '<p class="nr">Quiz · Frage ' + (i + 1) + ' von 5</p><div class="fortschritt" aria-hidden="true"><i style="width:100%"></i></div><p class="label">Kurzes Quiz</p><h2 class="frage">' + e(F.f) + '</h2><div class="wahl" role="group" aria-label="Antworten">' +
      F.o.map(function (t, k) {
        var kl = wahl === k ? (k === F.r ? ' gut' : ' schlecht') : '';
        return '<button class="opt' + kl + '" type="button" data-k="' + k + '"' + (richtig ? ' disabled' : '') + ' aria-pressed="' + (wahl === k) + '"><b>' + 'ABC'[k] + '</b><span>' + e(t) + '</span></button>';
      }).join('') + '</div>';
    if (wahl !== undefined) h += richtig ? '<p class="gemerkt" role="status"><b>Richtig.</b> ' + e(F.gut) + '</p>' : '<p class="fehler" role="status"><b>Nicht ganz.</b> ' + e(F.schlecht) + ' Probier es noch einmal.</p>';
    else h += '<p class="hinweis">Tippe auf eine Antwort.</p>';
    if (richtig) h += '<button class="knopf" type="button" id="vor">' + (letzte ? 'Quiz abschließen' : 'Nächste Frage') + '</button>';
    el.innerHTML = h;
    el.querySelectorAll('[data-k]').forEach(function (b) { b.addEventListener('click', function () { frage(i, Number(b.getAttribute('data-k'))); }); });
    var vor = document.getElementById('vor'); if (vor) { vor.focus(); vor.addEventListener('click', function () { if (letzte) abschliessen(); else { frage(i + 1); oben(); } }); }
  }
  function abschliessen(fehler) {
    if (INFO && INFO.ich && !fehler) { senden({}); return; }
    el.innerHTML = '<h1>Fast <em>geschafft</em>.</h1><p class="unter">Alle 5 Fragen richtig. Wie heißt du? Dann tragen wir das Training für dich ein.</p>' + (fehler ? '<p class="fehler">' + e(fehler) + '</p>' : '') +
      '<form id="f" novalidate><div class="feld"><label for="vn">Vorname</label><input id="vn" type="text" autocomplete="given-name" maxlength="80" required></div>' +
      '<div class="feld"><label for="nn">Nachname</label><input id="nn" type="text" autocomplete="family-name" maxlength="80" required></div>' +
      '<div class="versteckt" aria-hidden="true"><label for="ws">Website</label><input id="ws" tabindex="-1" autocomplete="off"></div>' +
      '<button class="knopf" type="submit" id="los">Training abschließen</button></form>';
    ['vn', 'nn'].forEach(function (k) { if (NAME[k]) document.getElementById(k).value = NAME[k]; });
    document.getElementById(NAME.vn ? 'nn' : 'vn').focus();
    document.getElementById('f').addEventListener('submit', function (ev) {
      ev.preventDefault();
      NAME.vn = document.getElementById('vn').value.trim(); NAME.nn = document.getElementById('nn').value.trim();
      if (!NAME.vn || !NAME.nn) { abschliessen('Bitte Vor- und Nachnamen eingeben.'); return; }
      document.getElementById('los').disabled = true;
      senden({ vorname: NAME.vn, nachname: NAME.nn, website: document.getElementById('ws').value });
    });
  }
  function senden(b) {
    b.fn = 'training_fertig'; b.richtig = '5';
    if (b.vorname) { delete b.t; }
    post(b).then(function (r) {
      if (!r.ok) { if (r.name_fehlt || b.vorname) { INFO = Object.assign({}, INFO, { ich: null }); abschliessen(r.meldung); } else fehlerSeite(r.meldung || 'Das hat gerade nicht geklappt.'); return; }
      var s = saisonLang(r.saison);
      el.innerHTML = '<div class="mitte"><div class="ok" aria-hidden="true">✓</div><h1><em>Geschafft</em>.</h1><p class="unter">5 von 5 Fragen richtig. Danke, dass du auf dich und alle anderen achtest.</p></div>' +
        '<div class="bestaetigt"><p class="label">Bestätigt</p><b>Sicherheitsunterweisung</b><br>' + e(r.name || r.vorname || '') + ' · ' + e(r.training_am) + '<br>gilt für die Saison ' + e(s.name) + (s.bis ? ' (bis ' + e(s.bis) + ')' : '') + '</div>' +
        '<p class="label">Am Einsatztag</p>' + heute() +
        '<button class="knopf zweit" type="button" id="nochmal">Training noch einmal ansehen</button>';
      document.getElementById('nochmal').addEventListener('click', function () { schritt(0); });
      oben();
    });
  }
  function heute() {
    return '<dl class="heute"><div><dt>Spieltagsleitung</dt><dd>beim Einchecken</dd></div><div><dt>Erste Hilfe und Defibrillator</dt><dd>Hallenwart, Untergeschoss</dd></div>' +
      '<div><dt>Sammelplatz</dt><dd>' + (SAMMELPLATZ ? e(SAMMELPLATZ) : 'sagt dir die Spieltagsleitung') + '</dd></div><div><dt>Notruf</dt><dd><a href="tel:112">112</a></dd></div></dl>';
  }

  // ---------- Unfall ----------
  function heuteIso() { var d = new Date(); return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2); }
  function jetztZeit() { var d = new Date(); return ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2); }
  var WERTE = null;
  function unfallStart() {
    if (!K) { el.innerHTML = '<h1>Unfall <em>melden</em>.</h1><p class="fehler">Bitte öffne das Formular über den Link beim Einchecken oder scanne den QR-Code am Aushang. Im Notfall zuerst <a href="tel:112">112</a>.</p>'; return; }
    post({ fn: 'unfall_info' }).then(function (r) {
      if (!r.ok) { el.innerHTML = '<h1>Unfall <em>melden</em>.</h1><p class="fehler">' + e(r.meldung || 'Das hat gerade nicht geklappt.') + '</p>'; return; }
      INFO = r;
      var t = (r.termine || []).filter(function (x) { return String(x.v) === V; })[0] || ((r.termine || []).length === 1 ? r.termine[0] : null);
      WERTE = { person_typ: 'Helfer', datum: heuteIso(), uhrzeit: jetztZeit(), v: t ? String(t.v) : '', ort: t ? [t.titel, t.ort].filter(Boolean).join(', ') : '', gemeldet_von: r.ich ? r.ich.name : '' };
      unfallFormular('');
    });
  }
  function unfallFormular(fehler, feldName) {
    var w = WERTE, termine = (INFO && INFO.termine) || [];
    var f = function (n, l, pflicht, typ, extra) {
      var inner = typ === 'area' ? '<textarea id="u-' + n + '" name="' + n + '" rows="4" maxlength="3000"' + (pflicht ? ' required' : '') + '>' + e(w[n] || '') + '</textarea>'
        : '<input id="u-' + n + '" name="' + n + '" type="' + (typ || 'text') + '" value="' + e(w[n] || '') + '" maxlength="200"' + (pflicht ? ' required' : '') + (extra || '') + '>';
      return '<div class="feld"><label for="u-' + n + '">' + l + (pflicht ? ' <span class="pflicht" aria-hidden="true">*</span>' : ' <span class="frei">(freiwillig)</span>') + '</label>' + inner + '</div>';
    };
    var wahl = function (n, l, opts, pflicht) {
      return '<div class="feld"><label for="u-' + n + '">' + l + (pflicht ? '' : ' <span class="frei">(freiwillig)</span>') + '</label><select id="u-' + n + '" name="' + n + '">' + opts.map(function (o) { var v = Array.isArray(o) ? o[0] : o, t = Array.isArray(o) ? o[1] : o; return '<option value="' + e(v) + '"' + (String(w[n] || '') === String(v) ? ' selected' : '') + '>' + e(t) + '</option>'; }).join('') + '</select></div>';
    };
    var liste = function (id, opts) { return '<datalist id="' + id + '">' + opts.map(function (o) { return '<option value="' + e(o) + '">'; }).join('') + '</datalist>'; };
    el.innerHTML = '<p class="label">Unfallmeldung</p><h1>Was ist <em>passiert</em>?</h1>' +
      '<p class="unter">Wie im Verbandbuch, nur online. Auch kleine Verletzungen eintragen: Das schützt die verletzte Person, falls später Beschwerden kommen. Im Notfall zuerst <a href="tel:112">112</a>.</p>' +
      (fehler ? '<p class="fehler" role="alert">' + e(fehler) + '</p>' : '') +
      '<form id="f" novalidate>' +
      '<fieldset><legend><span>1</span> Wer ist verletzt?</legend>' + f('person_name', 'Name', true, 'text', ' autocomplete="off"') +
      wahl('person_typ', 'Die Person ist …', [['Helfer', 'Helfer'], ['Spieler', 'Spieler'], ['Gast', 'Gast'], ['Mitarbeiter', 'Mitarbeiter'], ['Sonstige', 'Sonstige']], true) + f('telefon', 'Telefon', false, 'tel', ' autocomplete="off"') + '</fieldset>' +
      '<fieldset><legend><span>2</span> Wann und wo?</legend><div class="zwei">' + f('datum', 'Datum', true, 'date', ' max="' + heuteIso() + '"') + f('uhrzeit', 'Uhrzeit', true, 'time') + '</div>' +
      (termine.length > 1 ? wahl('v', 'Veranstaltung', [['', 'bitte wählen']].concat(termine.map(function (x) { return [String(x.v), x.titel]; })), false) : '') +
      f('ort', 'Ort', true, 'text', ' placeholder="z. B. Riethsporthalle, Tribüne Nord"') + '</fieldset>' +
      '<fieldset><legend><span>3</span> Hergang</legend>' + f('hergang', 'Was ist passiert?', true, 'area') + '</fieldset>' +
      '<fieldset><legend><span>4</span> Verletzung</legend>' + f('verletzung_art', 'Art der Verletzung', false, 'text', ' list="l-art"') + liste('l-art', ['Prellung', 'Verstauchung', 'Schnitt', 'Kopf', 'Sonstiges']) +
      f('verletzung', 'Körperteil und Umfang', true, 'text') + '</fieldset>' +
      '<fieldset><legend><span>5</span> Erste Hilfe</legend>' + f('erste_hilfe', 'Was wurde gemacht?', false, 'text', ' list="l-eh"') + liste('l-eh', ['Kühlung', 'Pflaster/Verband', 'Rettungsdienst', 'Keine']) +
      '<div class="zwei">' + f('ersthelfer', 'Ersthelfer', false) + f('erste_hilfe_um', 'Uhrzeit', false, 'time') + '</div>' +
      wahl('arzt', 'Arzt oder Krankenhaus?', [['', 'bitte wählen'], ['Nein', 'Nein'], ['Ja', 'Ja'], ['Weiß nicht', 'Weiß nicht']], false) + '</fieldset>' +
      '<fieldset><legend><span>6</span> Zeugen und Meldende</legend>' + f('zeugen', 'Zeugen', false) + f('gemeldet_von', 'Gemeldet von', true, 'text', ' autocomplete="name"') + '</fieldset>' +
      '<div class="versteckt" aria-hidden="true"><label for="ws">Website</label><input id="ws" tabindex="-1" autocomplete="off"></div>' +
      '<p class="hinweis">Vertraulich: Die Meldung sehen nur die Verantwortlichen für Veranstaltungen bei den Basketball Löwen. Aufbewahrung 5 Jahre, dann wird sie gelöscht (<a href="/datenschutz.html#helfer-checkin">Datenschutz</a>).</p>' +
      '<button class="knopf" type="submit" id="los">Unfall melden</button></form>';
    var fe = feldName && document.getElementById('u-' + feldName); if (fe) fe.focus(); else if (fehler) oben();
    var form = document.getElementById('f');
    form.addEventListener('submit', function (ev) {
      ev.preventDefault();
      Array.prototype.forEach.call(form.elements, function (x) { if (x.name) WERTE[x.name] = x.value.trim(); });
      var pf = [['person_name', 'Bitte den Namen der verletzten Person angeben.'], ['datum', 'Bitte das Datum angeben.'], ['uhrzeit', 'Bitte die Uhrzeit angeben.'], ['ort', 'Bitte den Ort angeben.'],
        ['hergang', 'Bitte kurz beschreiben, was passiert ist.'], ['verletzung', 'Bitte Körperteil und Umfang der Verletzung angeben.'], ['gemeldet_von', 'Bitte angeben, wer die Meldung macht.']];
      for (var i = 0; i < pf.length; i++) if (!WERTE[pf[i][0]]) { unfallFormular(pf[i][1], pf[i][0]); return; }
      document.getElementById('los').disabled = true;
      var u = {}; ['person_name', 'person_typ', 'telefon', 'datum', 'uhrzeit', 'ort', 'hergang', 'verletzung_art', 'verletzung', 'erste_hilfe', 'ersthelfer', 'erste_hilfe_um', 'arzt', 'zeugen', 'gemeldet_von'].forEach(function (k) { u[k] = WERTE[k] || ''; });
      post({ fn: 'unfall_melden', v: WERTE.v || V, unfall: u, website: document.getElementById('ws').value }).then(function (r) {
        if (!r.ok) { unfallFormular(r.meldung || 'Das hat gerade nicht geklappt.', r.feld); return; }
        el.innerHTML = '<div class="mitte"><div class="ok" aria-hidden="true">✓</div><h1><em>Danke</em>.</h1><p class="unter">Die Unfallmeldung ist gespeichert. Sag bitte auch der Spieltagsleitung kurz Bescheid.</p></div>' +
          '<p class="hinweis">Fällt die verletzte Person mehr als drei Tage aus, melden wir den Unfall der Unfallversicherung.</p>' +
          '<button class="knopf zweit" type="button" id="neu">Weiteren Unfall melden</button>';
        document.getElementById('neu').addEventListener('click', function () { unfallStart(); });
        oben();
      });
    });
  }

  if (SEITE === 'unfall') unfallStart(); else trainingStart();
})();
