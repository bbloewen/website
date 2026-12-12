/* Gemeinsamer Spendenbaustein (partials/spendenformular.html) für spenden.html und die Löwenpark-Spendenseite.
   Marko 01.12.2026: Angaben und Wahl der Spendenbescheinigung VOR dem Absprung zu PayPal, auf beiden Seiten gleich;
   eine gemeinsame Dankesseite (spenden-danke.html).

   Ablauf beim Absenden:
   1. Spendennummer bilden: fünf Zeichen ohne verwechselbare Zeichen. Der Spender sieht sie als „SPENDE-XXXXX“
      (Marko 12.12.2026: so ist auch ohne Zweck klar, dass es eine Spende ist), 305 speichert sie als „SP-XXXXX“
      und erkennt beide Schreibweisen (spendennummer_aus, Migration 995).
   2. Angaben als JSON an 305 schicken (n8n-Webhook spende-angaben, baut die 305-Sitzung).
   3. PayPal: weiter zu PayPal im selben Tab, Betrag vorbelegt, die Nummer reist im Feld custom mit;
      PayPal leitet danach auf die Dankesseite zurück. Überweisung: direkt zur Dankesseite mit den Bankdaten.
   Was die Dankesseite anzeigen soll (Nummer, Betrag, Verwendungszweck, Wahl), liegt im sessionStorage;
   in der Adresse steht nur Quelle, Zahlweg und Nummer, nie persönliche Angaben.

   custom bzw. Verwendungszweck: „[<Zweck> ]SPENDE-XXXXX[ Name: <Anzeigename>]“, bei allgemeinen Spenden ohne Zweckwort. Für Löwenpark-Spenden beginnt er mit
   „LÖWENPARK“ und „Name: …“ steht am Ende: daran erkennt n8n die Spende für den Spendenstand und den Namen
   für die Danke-Liste (crm-db/n8n/loewenpark-spendenstand.js). Der item_name „Spende Einrichtung CATL Löwenpark“
   bleibt für Löwenpark-Spenden unverändert.

   An 305 (JSON): { nummer, betrag, zweck, verwendungszweck, zahlweg: "paypal"|"ueberweisung", bescheinigung,
     vorname, nachname, firma, email, strasse, plz, ort (bei bescheinigung), anzeigename, quelle, website (Bot-Falle) } */
(function () {
  var ZIEL = 'https://ticketing.basketball-loewen.com/webhook/spende-angaben';
  var PAYPAL_BUSINESS_ID = '2NYCEWVGCGCF2';
  var DANKE = location.origin + '/spenden-danke.html';   // gleiche Herkunft wie die Spendenseite (live: https://basketball-loewen.com)
  var ZWECK = {
    allgemein: { text: 'Spende', paypal: 'Spende Basketball Löwen Erfurt' },
    loewenpark: { text: 'LÖWENPARK', paypal: 'Spende Einrichtung CATL Löwenpark' },
    baskidball: { text: 'BasKIDball', paypal: 'Spende Basketball Löwen Erfurt — BasKIDball' },
    sportvernetzt: { text: 'SPORT VERNETZT', paypal: 'Spende Basketball Löwen Erfurt — SPORT VERNETZT' },
    waidloewen: { text: 'WAID-Löwen', paypal: 'Spende Basketball Löwen Erfurt — WAID-Löwen' },
    nachwuchs: { text: 'Nachwuchs', paypal: 'Spende Basketball Löwen Erfurt — Nachwuchs' }
  };

  var form = document.getElementById('spenden-formular');
  if (!form) return;
  var huelle = form.closest('[data-spenden-quelle]');
  var quelle = (huelle && huelle.getAttribute('data-spenden-quelle')) || 'spenden';
  var fest = huelle && huelle.getAttribute('data-spenden-zweck');
  var $ = function (id) { return document.getElementById(id); };
  var status = $('sf-status'), knopf = $('sf-absenden');
  var gewaehlt = 100;

  function wert(name) { var r = form.querySelector('input[name="' + name + '"]:checked'); return r ? r.value : ''; }
  function zweck() { return fest || $('sf-zweck').value; }
  function zeige(text, art) { status.textContent = text; status.className = 'form-status visible ' + art; }
  function betragZahl(text) {
    var t = String(text || '').replace(/[€\s]/g, '');
    if (!t) return null;
    if (t.indexOf(',') >= 0) t = t.replace(/\./g, '').replace(',', '.');
    var n = Number(t);
    return isFinite(n) && n > 0 && n < 1000000 ? Math.round(n * 100) / 100 : null;
  }
  function betrag() { var eigen = $('sf-betrag').value.trim(); return eigen ? betragZahl(eigen) : gewaehlt; }
  function nummer() {
    var zeichen = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789', z = new Uint8Array(5), s = '';
    (window.crypto || window.msCrypto).getRandomValues(z);
    for (var i = 0; i < z.length; i++) s += zeichen[z[i] % zeichen.length];
    return s;
  }
  function anzeigename() {
    return zweck() === 'loewenpark' && wert('wand') === 'ja' ? $('sf-anzeigename').value.replace(/\s+/g, ' ').trim().slice(0, 60) : '';
  }

  function umschalten() {
    var mit = wert('bescheinigung') !== 'nein';
    $('sf-anschrift').hidden = !mit;
    $('sf-anschrift').querySelectorAll('input').forEach(function (i) { i.required = mit; });
    var lp = zweck() === 'loewenpark';
    $('sf-wand').hidden = !lp;
    $('sf-anzeigename-feld').hidden = !(lp && wert('wand') === 'ja');
    knopf.textContent = wert('zahlweg') === 'ueberweisung' ? 'Weiter zu den Bankdaten' : 'Weiter zu PayPal';
    // Parkettwand (Marko 02.12.2026): ab 100 € genau ein Stück je Spender, Hinweis nur bei Löwenpark-Spenden
    var b = betrag();
    $('sf-parkett').hidden = !(lp && b !== null && b >= 100);
  }

  // Seitenwerte: fester Zweck (Löwenpark-Seite) oder Vorauswahl per ?zweck=… (z. B. Spieltagsinfo)
  if (fest) { $('sf-zweck').value = fest; $('sf-zweck-feld').hidden = true; }
  else {
    var wunsch = new URLSearchParams(location.search).get('zweck');
    if (wunsch && ZWECK[wunsch]) $('sf-zweck').value = wunsch;
  }

  if (fest === 'loewenpark') {
    var knoepfe = form.querySelectorAll('[data-betrag]');
    [50, 100, 250, 500].forEach(function (w, i) { knoepfe[i].setAttribute('data-betrag', w); knoepfe[i].textContent = w + ' €'; knoepfe[i].classList.toggle('is-active', w === 100); });
    for (var k = 4; k < knoepfe.length; k++) knoepfe[k].remove();
  }
  form.querySelectorAll('[data-betrag]').forEach(function (b) {
    b.addEventListener('click', function () {
      form.querySelectorAll('[data-betrag]').forEach(function (x) { x.classList.toggle('is-active', x === b); });
      gewaehlt = Number(b.getAttribute('data-betrag'));
      $('sf-betrag').value = '';
      umschalten();
    });
  });
  $('sf-betrag').addEventListener('input', function () {
    var leer = !this.value.trim();
    form.querySelectorAll('[data-betrag]').forEach(function (x) { x.classList.toggle('is-active', leer && Number(x.getAttribute('data-betrag')) === gewaehlt); });
    umschalten();
  });
  form.addEventListener('change', umschalten);
  umschalten();

  function senden(daten) {
    var ctrl = window.AbortController ? new AbortController() : null;
    var uhr = ctrl ? setTimeout(function () { ctrl.abort(); }, 8000) : null;
    return fetch(ZIEL, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(daten),
      keepalive: true, signal: ctrl ? ctrl.signal : undefined
    }).then(function (r) {
      if (uhr) clearTimeout(uhr);
      if (r.ok) return;
      return r.json().catch(function () { return {}; }).then(function (j) {
        var f = new Error('HTTP ' + r.status);
        f.meldung = r.status === 400 && j && j.meldung ? j.meldung : '';
        throw f;
      });
    });
  }

  function weiter(d) {
    try {
      sessionStorage.setItem('spende', JSON.stringify({
        nummer: d.code, betrag: d.betrag, verwendungszweck: d.verwendungszweck, zahlweg: d.zahlweg,
        bescheinigung: d.bescheinigung, quelle: quelle, zweck: d.zweck
      }));
    } catch (e) { /* ohne Speicher zeigt die Dankesseite die Grundfassung */ }
    var zurueck = DANKE + '?q=' + encodeURIComponent(quelle) + '&w=' + d.zahlweg + '&nr=' + encodeURIComponent(d.code);
    if (d.zahlweg === 'ueberweisung') { location.href = zurueck; return; }
    location.href = 'https://www.paypal.com/donate?business=' + encodeURIComponent(PAYPAL_BUSINESS_ID) +
      '&amount=' + d.betrag.toFixed(2) + '&currency_code=EUR' +
      '&item_name=' + encodeURIComponent(ZWECK[d.zweck].paypal) +
      '&custom=' + encodeURIComponent(d.verwendungszweck) +
      '&return=' + encodeURIComponent(zurueck) +
      '&cancel_return=' + encodeURIComponent(location.href.split('#')[0]);
  }

  form.addEventListener('submit', function (e) {
    e.preventDefault();
    var b = betrag();
    if (b === null) {
      $('sf-betrag').setCustomValidity('Bitte einen Betrag wie 50,00 eingeben.');
      $('sf-betrag').reportValidity();
      $('sf-betrag').setCustomValidity('');
      return;
    }
    if (!form.checkValidity()) { form.reportValidity(); return; }
    var mit = wert('bescheinigung') !== 'nein';
    var z = zweck(), s = nummer(), code = 'SPENDE-' + s, name = anzeigename();
    var d = {
      nummer: 'SP-' + s, code: code, betrag: b, zweck: z,
      verwendungszweck: (z === 'allgemein' ? '' : ZWECK[z].text + ' ') + code + (name ? ' Name: ' + name : ''),
      zahlweg: wert('zahlweg') === 'ueberweisung' ? 'ueberweisung' : 'paypal',
      bescheinigung: mit,
      vorname: $('sf-vorname').value.trim(), nachname: $('sf-nachname').value.trim(),
      firma: $('sf-firma').value.trim(), email: $('sf-email').value.trim(),
      strasse: mit ? $('sf-strasse').value.trim() : '', plz: mit ? $('sf-plz').value.trim() : '', ort: mit ? $('sf-ort').value.trim() : '',
      anzeigename: name, quelle: quelle, website: $('sf-website').value
    };
    knopf.disabled = true;
    zeige('Einen Moment …', 'success');
    senden(d).then(function () {
      if (window.goatcounter && window.goatcounter.count) {
        window.goatcounter.count({ path: 'spende-' + quelle + '-' + d.zahlweg, title: 'Spende gestartet', event: true });
      }
      weiter(d);
    }).catch(function (f) {
      knopf.disabled = false;
      if (f && f.meldung) { zeige(f.meldung, 'error'); return; }
      zeige('Deine Angaben konnten wir gerade nicht speichern. Bitte versuch es gleich noch einmal oder schreib an info@basketball-loewen.com.', 'error');
    });
  });
})();
