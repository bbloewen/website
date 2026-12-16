/* Anmeldung von Firmen zu einem Firmen-Event (Landingpage Stufe 2, Marko 10.12. und 16.12.2026; Migration 1064 in loewen-os).
   Wird von /anmeldung/?v=<Veranstaltung> benutzt, wenn die Veranstaltung in 305 „als Firma“ angemeldet wird. Heimspiele mit freien
   Plätzen, Ticketpakete und Texte kommen aus einladung-info (Feld firmen), angemeldet wird über firmenevent-anmeldung (n8n):
   Kontingent, Bestätigung und Tickets wie bisher auf den eigenen Firmen-Event-Seiten. Ansprache: Sie. */
window.AnmeldungFirma = (function () {
  var API = 'https://ticketing.basketball-loewen.com/webhook/';
  var $ = function (id) { return document.getElementById(id); };
  var MAILMUSTER = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
  function el(tag, attrs, text) { var e = document.createElement(tag); Object.keys(attrs || {}).forEach(function (k) { e.setAttribute(k, attrs[k]); }); if (text != null) e.textContent = text; return e; }
  function https(u) { return /^https:\/\//.test(u || '') ? u : ''; }
  function kurz(g) { return String(g.wochentag || '').slice(0, 2) + ', ' + String(g.datum || '').slice(0, 6) + ' · ' + g.zeit + ' Uhr'; }

  function start(d, hilfe) {
    var f = d.firmen, spiele = f.spiele || [], form = $('fe-form'), fehler = $('fe-error'), knopf = $('fe-submit'), geladen = Date.now();
    var paket = function (t) { return (f.pakete || []).filter(function (p) { return p.typ === t; })[0] || null; };
    var vip = paket('vip'), ma = paket('standard'), spiel = null, maMax = 0;
    var wVip = $('fe-will-vip'), wMa = $('fe-will-ma'), zahl = $('fe-ma');
    var gast = ((d.landingpage || {}).gastgeber || {}).name || '';

    /* Überblick: ein Spiel steht fest, bei mehreren wählt die Firma */
    if (spiele.length) {
      var e0 = spiele[0], e1 = spiele[spiele.length - 1], eins = spiele.length === 1;
      $('an-datum').textContent = eins ? e0.wochentag + ', ' + e0.datum + ', ' + e0.zeit + ' Uhr' : spiele.length + ' Heimspiele zur Auswahl';
      $('an-zeit').textContent = eins ? 'gegen ' + e0.gegner + ', Einlass ab ' + e0.einlass + ' Uhr' : e0.datum.slice(0, 6) + ' bis ' + e1.datum + ', Einlass eine Stunde vor dem Anpfiff';
      $('fe-unter').textContent = eins ? 'Anmeldeschluss: ' + e0.anmeldeschlussText : 'Anmeldung jeweils bis zwei Tage vor dem Spiel';
      $('fe-spiele').classList.toggle('fe-eins', eins);
      $('fe-spiele').querySelector('legend').textContent = eins ? 'Ihr Spiel' : 'Ihr Wunschspiel *';
    }
    if (!d.offen || !spiele.length || (!vip && !ma)) {
      var zu = $('cc-zu-text'); zu.textContent = 'Wenn Sie noch dabei sein möchten, schreiben Sie uns an ';
      zu.appendChild(el('a', { href: 'mailto:tickets@basketball-loewen.com' }, 'tickets@basketball-loewen.com')); zu.appendChild(document.createTextNode('.'));
      if (!spiele.length) $('an-ueberblick').hidden = true;
      hilfe.zeige('cc-state-zu'); return;
    }

    spiele.forEach(function (g, i) {
      var z = el('label', { 'class': 'fe-spiel' }), r = el('input', { type: 'radio', name: 'spiel', value: g.slug }); if (!i) r.checked = true;
      z.appendChild(r); z.appendChild(el('span', { 'class': 'fe-spiel-datum' }, kurz(g))); z.appendChild(el('span', { 'class': 'fe-spiel-gegner' }, 'gegen ' + g.gegner)); z.appendChild(el('span', { 'class': 'fe-spiel-rest', 'aria-live': 'polite' }));
      r.addEventListener('change', stand); $('fe-spiele').appendChild(z);
    });
    $('fe-vip-teil').hidden = !vip; $('fe-ma-teil').hidden = !ma;
    if (!vip) wVip.checked = false; if (!ma) wMa.checked = false;
    /* Gibt es nur ein Paket, ist nichts an- oder abzuwählen */
    if (!vip || !ma) { wVip.hidden = wMa.hidden = true; }
    $('fe-datenschutz-text').textContent = 'gelesen und bin einverstanden, dass meine Angaben zur Abwicklung gespeichert' + (gast && (d.landingpage.gastgeber.art === 'logo') ? ' und mit ' + gast + ' abgestimmt' : '') + ' werden. *';
    if (f.automatisch === false) $('fe-danke-tickets').textContent = 'Ihre Tickets schicken wir Ihnen rechtzeitig vor dem Spiel per E-Mail.';

    function anzahl() { return wMa.checked ? (parseInt(zahl.value, 10) || 0) : 0; }
    function setze(w) { var n = parseInt(w, 10); if (isNaN(n)) n = ma ? ma.von : 1; if (ma) zahl.value = Math.max(ma.von, Math.min(maMax, n)); summe(); }
    function summe() {
      var n = anzahl(), teile = [], gesamt = n + (wVip.checked ? vip.bis : 0);
      if (wVip.checked) teile.push(vip.bis + (vip.bis === 1 ? ' VIP-Ticket' : ' VIP-Tickets'));
      if (wMa.checked) teile.push(n + (n === 1 ? ' Ticket' : ' Tickets') + ' Block ' + ma.block);
      $('fe-summe').textContent = !teile.length ? 'Bitte wählen Sie mindestens ein Ticketpaket.' : 'Ihre Auswahl: ' + teile.join(' + ') + (teile.length > 1 ? ' = ' + gesamt + ' Tickets' : '');
    }
    function felder() {
      $('fe-vip-block').hidden = !wVip.checked; $('fe-gf-row').hidden = form.gf_same.checked;
      $('fe-ma-block').hidden = !wMa.checked; summe();
    }
    function stand() {
      var wahl = form.querySelector('input[name="spiel"]:checked'); spiel = spiele.filter(function (g) { return g.slug === wahl.value; })[0];
      form.querySelectorAll('.fe-spiel').forEach(function (z) { z.classList.toggle('fe-aktiv', z.querySelector('input').checked); });
      if (vip) { wVip.disabled = spiel.rest_vip < vip.bis; $('fe-label-vip').textContent = wVip.disabled ? vip.bezeichnung + ': für dieses Spiel schon alle vergeben' : vip.bezeichnung; if (wVip.disabled) wVip.checked = false; else if (!ma) wVip.checked = true; }
      if (ma) {
        wMa.disabled = spiel.rest_standard < ma.von; $('fe-label-ma').textContent = wMa.disabled ? ma.bezeichnung + ': für dieses Spiel schon alle vergeben' : ma.bezeichnung + ' in Block ' + ma.block; if (wMa.disabled) wMa.checked = false; else if (!vip) wMa.checked = true;
        maMax = Math.max(ma.von, Math.min(ma.bis, spiel.rest_standard)); zahl.min = ma.von; zahl.max = maMax; $('fe-ma-label').textContent = 'Anzahl (' + ma.von + ' bis ' + maMax + ') *';
        $('fe-rest').textContent = !wMa.disabled && spiel.rest_standard <= 40 ? 'Noch ' + spiel.rest_standard + ' Plätze für Mitarbeitende frei.' : '';
        if (!wMa.disabled) setze(zahl.value);
      }
      felder();
    }
    [wVip, wMa, form.gf_same].forEach(function (x) { x.addEventListener('change', felder); });
    $('fe-minus').addEventListener('click', function () { setze((parseInt(zahl.value, 10) || 1) - 1); });
    $('fe-plus').addEventListener('click', function () { setze((parseInt(zahl.value, 10) || 0) + 1); });
    zahl.addEventListener('input', summe); zahl.addEventListener('change', function () { setze(zahl.value); });
    stand(); hilfe.zeige('fe-form');

    function melde(t) { fehler.textContent = t; fehler.classList.add('visible'); }
    form.addEventListener('submit', function (ev) {
      ev.preventDefault(); fehler.classList.remove('visible');
      var w = function (n) { return form[n].value.trim(); }, fehlt = [], gleich = form.gf_same.checked;
      if (!wVip.checked && !wMa.checked) { melde('Bitte wählen Sie mindestens ein Ticketpaket.'); return; }
      if (!w('firma')) fehlt.push('Firma'); if (!w('ap_vorname')) fehlt.push('Vorname der Ansprechperson'); if (!w('ap_nachname')) fehlt.push('Nachname der Ansprechperson');
      if (!MAILMUSTER.test(w('ap_email'))) fehlt.push('E-Mail der Ansprechperson');
      if (wVip.checked && !gleich) { if (!w('gf_vorname')) fehlt.push('Vorname der Geschäftsführung'); if (!w('gf_nachname')) fehlt.push('Nachname der Geschäftsführung'); if (w('gf_email') && !MAILMUSTER.test(w('gf_email'))) fehlt.push('E-Mail der Geschäftsführung'); }
      if (wMa.checked && !(anzahl() >= ma.von && anzahl() <= maMax)) fehlt.push('Anzahl der Tickets');
      if (!form.datenschutz.checked) fehlt.push('Einverständnis zum Datenschutz');
      if (fehlt.length) { melde('Bitte prüfen Sie: ' + fehlt.join(', ') + '.'); return; }
      var gfV = !wVip.checked ? '' : gleich ? w('ap_vorname') : w('gf_vorname'), gfN = !wVip.checked ? '' : gleich ? w('ap_nachname') : w('gf_nachname');
      var p = new URLSearchParams(location.search), daten = { aktion: f.aktion, spiel: spiel.slug, firma: w('firma'), ansprechpartner: w('ap_vorname') + ' ' + w('ap_nachname'), ap_vorname: w('ap_vorname'), ap_nachname: w('ap_nachname'), ap_email: w('ap_email'), ap_telefon: w('ap_telefon'),
        vip: wVip.checked, gf_name: (gfV + ' ' + gfN).trim(), gf_vorname: gfV, gf_nachname: gfN, gf_email: !wVip.checked ? '' : gleich ? w('ap_email') : w('gf_email'), mitarbeitende: anzahl(), anmerkung: '', datenschutz: true,
        quelle: p.get('ref') || p.get('utm_source') || '', umfrage: '', website: form.website.value, elapsedMs: Date.now() - geladen };
      knopf.disabled = true; var text = knopf.textContent; knopf.textContent = 'Wird gesendet …';
      fetch(API + 'firmenevent-anmeldung', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(daten) })
        .then(function (r) { if (!r.ok) throw new Error('Serverfehler'); return r.json(); })
        .then(function (a) {
          if (!a.ok) {
            knopf.disabled = false; knopf.textContent = text;
            melde(a.grund === 'geschlossen' ? 'Die Anmeldung für dieses Spiel ist schon geschlossen. Bitte wählen Sie ein anderes Spiel.' : a.grund === 'eingabe' ? 'Bitte prüfen Sie Ihre Angaben.'
              : a.grund === 'stoerung' ? 'Die Anmeldung ist gerade nicht erreichbar. Bitte versuchen Sie es in ein paar Minuten noch einmal.' : a.art === 'vip' ? 'Die VIP-Tickets sind für dieses Spiel leider schon alle vergeben.' : a.restStandard > 0 ? 'Für so viele Tickets reicht es nicht mehr. Bitte wählen Sie höchstens ' + a.restStandard + ' Tickets für Mitarbeitende.'
              : 'Für dieses Spiel sind leider alle Plätze vergeben. Schreiben Sie uns an tickets@basketball-loewen.com, wir setzen Sie auf die Warteliste.');
            return;
          }
          $('fe-danke-mail').textContent = daten.ap_email;
          $('fe-danke-spiel').textContent = spiel.wochentag + ', ' + spiel.datum + ', ' + spiel.zeit + ' Uhr gegen ' + spiel.gegner;
          if (https(spiel.google)) $('fe-kal-google').href = spiel.google; if (https(spiel.ics)) $('fe-kal-ics').href = spiel.ics;
          hilfe.zeige('fe-state-danke');
          if (window.LoewenNewsletter) LoewenNewsletter.anbieten($('fe-newsletter'), { vorname: daten.ap_vorname, email: daten.ap_email, sie: true, quelle: 'firmenevent-' + f.aktion });
          if (window.goatcounter && window.goatcounter.count) window.goatcounter.count({ path: 'firmenevent-anmeldung-' + f.aktion, title: 'Firmenevent Anmeldung', event: true });
          $('anmeldung').scrollIntoView({ behavior: 'smooth', block: 'center' });
        })
        .catch(function () { knopf.disabled = false; knopf.textContent = text; melde('Das hat leider nicht geklappt. Bitte versuchen Sie es noch einmal oder schreiben Sie uns an tickets@basketball-loewen.com.'); });
    });
  }
  return { start: start };
})();
