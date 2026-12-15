/* Turnierplan live (Migration 1030 in loewen-os, Idee 351, Marko 15.12.2026). Vorbild: Aarons Seite zum Sponsorenturnier (Spielplan, Tabellen, Regeln, eigenes Team).
   /turnier/?v=<Veranstaltung> zeigt Spielplan, Tabellen und Regeln, ohne Namen der Spielenden; lädt alle 20 Sekunden neu, solange die Seite sichtbar ist.
   Mit &k=<Code> (Aushang am Kampfgerichtstisch) trägt das Kampfgericht Ergebnisse ein. Das gewählte Team merkt sich nur dieses Gerät (localStorage). */
(function () {
  var API = 'https://ticketing.basketball-loewen.com/webhook/turnier';
  var q = new URLSearchParams(location.search);
  var V = (q.get('v') || '').replace(/[^0-9]/g, '').slice(0, 12), K = (q.get('k') || '').replace(/[^0-9a-f]/g, '').slice(0, 40);
  var SPEICHER = 'loewen_turnier_team_' + V, D = null, REITER = 'plan', NUR_MEINE = false, ALLE_KG = false, SENDET = false, MELDUNG = null;
  function $(id) { return document.getElementById(id); }
  function e(x) { return String(x == null ? '' : x).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function mein() { try { return localStorage.getItem(SPEICHER) || ''; } catch (x) { return ''; } }
  function setzeMein(id) { try { if (id) localStorage.setItem(SPEICHER, id); else localStorage.removeItem(SPEICHER); } catch (x) {} }
  function post(b) {
    b.v = V; if (K) b.k = K;
    return fetch(API, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b), cache: 'no-store' })
      .then(function (r) { return r.json(); })
      .catch(function () { return { ok: false, meldung: 'Keine Verbindung. Bitte gleich noch einmal versuchen.' }; });
  }
  var TAGE = ['Sonntag', 'Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag'];
  function tag(iso) { if (!iso) return ''; var t = String(iso).slice(0, 10).split('-'); var d = new Date(Date.UTC(+t[0], +t[1] - 1, +t[2])); return TAGE[d.getUTCDay()] + ', ' + t[2] + '.' + t[1] + '.' + t[0]; }
  function gespielt(g) { return g.freilos || (g.punkte1 != null && g.punkte2 != null); }
  function teamName(g, s) { return s === 1 ? (g.team1 || '') : (g.team2 || ''); }

  function meldung() {
    var m = MELDUNG; $('tu-meldung').innerHTML = m ? '<p class="' + (m.ok ? 'gut' : 'fehler') + '" role="' + (m.ok ? 'status' : 'alert') + '">' + e(m.text) + '</p>' : '';
  }
  function kopf() {
    $('tu-titel').textContent = D.titel || 'Turnierplan';
    document.title = (D.titel || 'Turnierplan') + ' — Turnierplan — Basketball Löwen';
    $('tu-unter').textContent = [tag(D.datum), D.ort, D.modus_text].filter(Boolean).join(' · ');
    $('tu-reiter').hidden = false;
    $('tu-fuss').innerHTML = (D.stand ? 'Stand ' + e(D.stand) + ' Uhr, aktualisiert sich selbst.' : '') + (D.landingpage ? ' <a href="' + e(D.landingpage) + '">Zur Veranstaltung</a>' : '');
  }
  function teamWahl() {
    var m = mein(), t = (D.teams || []).slice().sort(function (a, b) { return a.name.localeCompare(b.name, 'de'); });
    if (!t.length) return '';
    return '<div class="filter"><label for="tu-mein">Mein Team</label><select id="tu-mein"><option value="">keins</option>' +
      t.map(function (x) { return '<option value="' + e(x.id) + '"' + (String(x.id) === m ? ' selected' : '') + '>' + e(x.name) + '</option>'; }).join('') + '</select>' +
      (m ? '<label><input type="checkbox" id="tu-nur"' + (NUR_MEINE ? ' checked' : '') + '> nur meine Spiele</label>' : '') + '</div>';
  }
  function spielZeile(g, m) {
    var meins = m && (String(g.team1_id) === m || String(g.team2_id) === m);
    var s1 = gespielt(g) && !g.freilos && g.punkte1 > g.punkte2, s2 = gespielt(g) && !g.freilos && g.punkte2 > g.punkte1;
    var seite = function (n, sieg, platz) { return n ? '<span class="' + (sieg ? 'sieg' : '') + '">' + e(n) + '</span>' : '<span class="platz">' + e(platz || 'offen') + '</span>'; };
    var erg = g.freilos ? '<span class="offen">Freilos</span>' : gespielt(g) ? e(g.punkte1 + ' : ' + g.punkte2) : '<span class="offen">–:–</span>';
    return '<div class="spiel' + (g.ko ? ' ko' : '') + (meins ? ' mein' : '') + '"><div class="meta">' + (g.feld ? 'Feld ' + e(g.feld) : '') + '<br>Nr. ' + e(g.nr) + '</div>' +
      '<div class="t1">' + seite(g.team1, s1, g.platzhalter1) + '</div><div class="erg">' + erg + '</div><div class="t2">' + (g.freilos ? '' : seite(g.team2, s2, g.platzhalter2)) + '</div>' +
      '<div class="phase">' + e(g.phase || '') + '</div></div>';
  }
  function plan() {
    var sp = D.spiele || [], m = mein(), h = '';
    if (D.kampfgericht) h += kampfgericht();
    h += '<div class="karte-innen"><h2>Spielplan</h2>' + teamWahl();
    if (!sp.length) return h + '<p class="unter">Die Spiele werden gerade ausgelost. Schau gleich noch einmal vorbei.</p></div>';
    var liste = NUR_MEINE && m ? sp.filter(function (g) { return String(g.team1_id) === m || String(g.team2_id) === m; }) : sp, letzt = null;
    liste.forEach(function (g) {
      var k = g.zeit || (g.phase && g.runde ? 'Runde ' + g.runde : '');
      if (k !== letzt) { h += '<div class="slot">' + e(g.zeit ? g.zeit + ' Uhr' : k) + '</div>'; letzt = k; }
      h += spielZeile(g, m);
    });
    if (D.naechste_runde || (D.modus === 'schweizer' && D.runde < D.runden && !D.fertig)) h += '<p class="erkl">Die nächste Runde wird ausgelost, sobald alle Spiele der Runde ' + e(D.runde) + ' gespielt sind.</p>';
    return h + '</div>';
  }
  function tabellen() {
    var tb = (D.tabellen || []).filter(function (t) { return (t.zeilen || []).length; }), m = mein(), sw = D.modus === 'schweizer', h = '';
    if ((D.platzierung || []).length) h += '<h2>Endstand</h2><ol class="podest">' + D.platzierung.map(function (p) { return '<li><b>' + e(p.platz) + '.</b> ' + (p.platz === 1 ? '🏆 ' : '') + e(p.team) + '</li>'; }).join('') + '</ol>';
    if (!tb.length) return h || '<h2>Tabellen</h2><p class="unter">Noch keine Tabelle: die Spiele werden gerade ausgelost.</p>';
    h += (h ? '<h3>' : '<h2>') + e(tb.length > 1 ? 'Tabellen' : tb[0].titel) + (h ? '</h3>' : '</h2>');
    tb.forEach(function (t) {
      if (tb.length > 1) h += '<h3>' + e(t.titel) + '</h3>';
      h += '<table><thead><tr><th>Pl.</th><th>Team</th><th title="Spiele">Sp</th><th title="Siege">S</th><th title="Niederlagen">N</th>' + (sw ? '<th title="Buchholz: Siege der Gegner">BH</th>' : '') + '<th title="Körbe">Körbe</th><th title="Korbdifferenz">+/-</th></tr></thead><tbody>' +
        t.zeilen.map(function (z) {
          return '<tr' + (String(z.team_id) === m ? ' class="mein"' : '') + '><td>' + e(z.platz) + '</td><td>' + e(z.name) + '</td><td>' + e(z.sp) + '</td><td><b>' + e(z.s) + '</b></td><td>' + e(z.n) + '</td>' +
            (sw ? '<td>' + e(z.bh) + '</td>' : '') + '<td>' + e(z.plus + ':' + z.minus) + '</td><td>' + e((z.kd > 0 ? '+' : '') + z.kd) + '</td></tr>';
        }).join('') + '</tbody></table>';
    });
    return h + '<p class="erkl">' + (sw ? 'Reihenfolge: Siege, Buchholz (Siege der bisherigen Gegner), Korbdifferenz, erzielte Punkte. Ein Freilos zählt als Sieg.' : 'Reihenfolge: Siege, bei zwei Teams mit gleich vielen Siegen der direkte Vergleich, dann Korbdifferenz, dann erzielte Punkte.') + '</p>';
  }
  function regeln() {
    var h = '<h2>Regeln</h2>' + (D.spielzeit ? '<p class="unter"><b>Spielzeit:</b> ' + e(D.spielzeit) + '</p>' : ''), liste = false;
    String(D.regeln || '').split(/\r?\n/).forEach(function (z) {
      z = z.trim();
      if (/^- /.test(z)) { if (!liste) { h += '<ul>'; liste = true; } h += '<li>' + e(z.slice(2)) + '</li>'; return; }
      if (liste) { h += '</ul>'; liste = false; }
      if (/^## /.test(z)) h += '<h3>' + e(z.slice(3)) + '</h3>'; else if (z) h += '<p class="unter">' + e(z) + '</p>';
    });
    if (liste) h += '</ul>';
    return '<div class="regeln">' + h + (D.regeln || D.spielzeit ? '' : '<p class="unter">Die Regeln erklärt die Turnierleitung vor Ort.</p>') + '</div>';
  }
  // Kampfgericht: zuerst die Spiele, deren Teams feststehen und die noch kein Ergebnis haben
  function kampfgericht() {
    var sp = (D.spiele || []).filter(function (g) { return g.team1 && g.team2 && !g.freilos && (ALLE_KG || !gespielt(g)); });
    var h = '<div class="karte kg"><h2>Ergebnis eintragen</h2><p class="unter" style="margin-bottom:8px">Kampfgericht: Punkte eintragen und speichern. Unentschieden gibt es nicht.</p>';
    h += sp.length ? sp.map(function (g) {
      return '<form class="kg-spiel" data-spiel="' + e(g.id) + '"><p class="kg-kopf">Nr. ' + e(g.nr) + (g.zeit ? ' · ' + e(g.zeit) + ' Uhr' : '') + (g.feld ? ' · Feld ' + e(g.feld) : '') + ' · ' + e(g.phase || '') + '</p>' +
        '<div class="kg-teams"><span class="t1">' + e(g.team1) + '</span><span class="eingabe"><input name="p1" inputmode="numeric" pattern="[0-9]*" maxlength="3" aria-label="Punkte ' + e(g.team1) + '" value="' + e(g.punkte1 == null ? '' : g.punkte1) + '">' +
        '<span aria-hidden="true">:</span><input name="p2" inputmode="numeric" pattern="[0-9]*" maxlength="3" aria-label="Punkte ' + e(g.team2) + '" value="' + e(g.punkte2 == null ? '' : g.punkte2) + '"></span><span>' + e(g.team2) + '</span></div>' +
        '<div class="kg-zeile"><button class="knopf" type="submit"' + (SENDET ? ' disabled' : '') + '>Speichern</button></div></form>';
    }).join('') : '<p class="unter">Gerade ist kein Spiel offen, dessen Teams feststehen.</p>';
    return h + '<p class="erkl"><button type="button" class="link" id="kg-alle">' + (ALLE_KG ? 'Nur offene Spiele zeigen' : 'Auch gespielte Spiele zeigen (zum Korrigieren)') + '</button></p></div>';
  }
  function zeichne() {
    if (!D) return;
    kopf(); meldung();
    $('t-plan').innerHTML = plan(); $('t-tab').innerHTML = tabellen(); $('t-regeln').innerHTML = regeln();
    ['plan', 'tab', 'regeln'].forEach(function (r) { $('t-' + r).hidden = r !== REITER; $('r-' + r).setAttribute('aria-selected', r === REITER ? 'true' : 'false'); });
  }
  function fehlerSeite(m) { $('t-plan').innerHTML = '<h2>Turnierplan</h2><p class="fehler">' + e(m) + '</p>'; }
  function laden() {
    return post({ fn: 'stand' }).then(function (d) {
      if (!d || !d.ok) { if (!D) fehlerSeite((d && d.meldung) || 'Der Turnierplan konnte nicht geladen werden.'); else { MELDUNG = { ok: false, text: (d && d.meldung) || 'Aktualisieren hat nicht geklappt.' }; meldung(); } return; }
      // Kampfgericht tippt gerade: nicht neu zeichnen, sonst sind die Eingaben weg
      var a = document.activeElement; D = d; if (MELDUNG && MELDUNG.ok) MELDUNG = null;
      if (a && a.closest && a.closest('.kg-spiel')) return;
      zeichne();
    });
  }
  if (!V) { fehlerSeite('Dieser Link ist unvollständig.'); return; }
  laden();
  setInterval(function () { if (!document.hidden && !SENDET) laden(); }, 20000);
  document.addEventListener('visibilitychange', function () { if (!document.hidden && D) laden(); });
  $('tu-reiter').addEventListener('click', function (ev) {
    var b = ev.target.closest('button[role="tab"]'); if (!b) return;
    REITER = b.id.slice(2); zeichne(); b.focus();
  });
  $('tu-reiter').addEventListener('keydown', function (ev) {
    if (ev.key !== 'ArrowRight' && ev.key !== 'ArrowLeft') return;
    var r = ['plan', 'tab', 'regeln'], i = r.indexOf(REITER); REITER = r[(i + (ev.key === 'ArrowRight' ? 1 : 2)) % 3]; zeichne(); $('r-' + REITER).focus();
  });
  document.addEventListener('change', function (ev) {
    if (ev.target.id === 'tu-mein') { setzeMein(ev.target.value); if (!ev.target.value) NUR_MEINE = false; zeichne(); $('tu-mein').focus(); }
    if (ev.target.id === 'tu-nur') { NUR_MEINE = ev.target.checked; zeichne(); $('tu-nur').focus(); }
  });
  document.addEventListener('click', function (ev) { if (ev.target.id === 'kg-alle') { ALLE_KG = !ALLE_KG; zeichne(); $('kg-alle').focus(); } });
  document.addEventListener('submit', function (ev) {
    var f = ev.target.closest('.kg-spiel'); if (!f) return;
    ev.preventDefault(); if (SENDET) return;
    var p1 = f.elements.p1.value.replace(/[^0-9]/g, ''), p2 = f.elements.p2.value.replace(/[^0-9]/g, '');
    if ((p1 === '') !== (p2 === '')) { MELDUNG = { ok: false, text: 'Bitte beide Punktzahlen eintragen (zum Löschen beide leeren).' }; meldung(); return; }
    SENDET = true; f.querySelector('button').disabled = true;
    post({ fn: 'ergebnis', spiel: f.getAttribute('data-spiel'), punkte1: p1, punkte2: p2 }).then(function (d) {
      SENDET = false;
      if (d && d.ok) { D = d; MELDUNG = { ok: true, text: d.meldung || 'Gespeichert.' }; document.activeElement && document.activeElement.blur && document.activeElement.blur(); }
      else MELDUNG = { ok: false, text: (d && d.meldung) || 'Das hat nicht geklappt.' };
      zeichne(); window.scrollTo({ top: 0, behavior: 'smooth' });
    });
  });
})();
