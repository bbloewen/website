/* Gemeinsame Dankesseite der Spenden (spenden-danke.html), Marko 01.12.2026.
   Kommt nach PayPal (Rücksprung) oder direkt aus dem Spendenbaustein (Überweisung, js/spenden-formular.js).
   Adresse: ?q=spenden|loewenpark &w=paypal|ueberweisung &nr=SPENDE-…  (keine persönlichen Angaben)
   sessionStorage „spende“: Nummer, Betrag, Verwendungszweck, Wahl der Bescheinigung.

   Weitersagen: Text mit Link zur Spendenseite, von der die Person kam (nicht zur Dankesseite), plus ?ref=weitersagen
   für GoatCounter. Am Handy öffnet „Teilen“ das Teilen-Menü des Telefons, sonst WhatsApp, E-Mail aus dem eigenen
   Postfach, Text kopieren. Wir verschicken selbst nichts an Dritte (Marko 01.12.2026, Empfehlungsmails = Werbung).
   Im Teilen-Text „LÖWENPARK“ ohne CATL (CATL nur auf der Website und in Pressetexten, Marko 01.12.2026). */
(function () {
  var p = new URLSearchParams(location.search);
  var spende = {};
  try { spende = JSON.parse(sessionStorage.getItem('spende') || '{}') || {}; } catch (e) { spende = {}; }
  var quelle = p.get('q') || spende.quelle || 'spenden';
  var weg = p.get('w') || spende.zahlweg || '';
  var nr = (p.get('nr') || spende.nummer || '').replace(/[^A-Z0-9-]/gi, '').slice(0, 12);
  var lp = quelle === 'loewenpark' || spende.zweck === 'loewenpark';   // Löwenpark-Spende (Text, Verwendungszweck)
  var vonLp = quelle === 'loewenpark';                                 // kam von der Löwenpark-Seite (Teilen-Link, Zurück)
  var $ = function (id) { return document.getElementById(id); };

  function euro(n) { return Number(n).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' €'; }
  function kopieren(text, knopf) {
    var fertig = function () { var alt = knopf.textContent; knopf.textContent = 'Kopiert'; setTimeout(function () { knopf.textContent = alt; }, 1600); };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(fertig, function () {});
  }

  // Einleitung je nach Herkunft
  if (lp) $('sd-lead').textContent = 'Deine Spende hilft uns, den CATL LÖWENPARK einzurichten.';

  // Überweisung: Bankdaten mit Verwendungszweck
  if (weg === 'ueberweisung') {
    $('ueberweisen').hidden = false;
    if (spende.betrag) $('sd-betrag').textContent = euro(spende.betrag);
    $('sd-zweck').textContent = spende.verwendungszweck || ((lp ? 'LÖWENPARK ' : '') + nr).trim() || 'Spende';
  }
  // GiroCode (EPC-QR) für die Banking-App: Empfänger, IBAN, Betrag und Verwendungszweck mit Spendennummer, genau wie
  // angezeigt (Marko 01.12.2026). Ohne Löwen in der Mitte (GiroCodes bleiben schlicht, s. js/qr-loewe.js).
  // Format EPC069-12: BCD / 002 / 1 (UTF-8) / SCT / BIC / Name / IBAN / EUR<Betrag> / Zweckcode / Referenz / Text
  if (weg === 'ueberweisung' && window.qrcode) {
    var b = Number(spende.betrag);
    var epc = ['BCD', '002', '1', 'SCT', 'HELADEF1WEM', 'Basketball Löwen e.V.', 'DE68820510000163131376',
      b > 0 && b < 1000000000 ? 'EUR' + b.toFixed(2) : '', '', '', $('sd-zweck').textContent.trim().slice(0, 140)].join('\n');
    try {
      qrcode.stringToBytes = qrcode.stringToBytesFuncs['UTF-8'];
      var q = qrcode(0, 'M'); q.addData(epc, 'Byte'); q.make();
      $('sd-girocode-bild').src = q.createDataURL(8, 16);
      $('sd-girocode').hidden = false;
    } catch (e) { /* ohne Code bleiben IBAN und Verwendungszweck zum Kopieren */ }
  }
  document.querySelectorAll('[data-sd-kopieren]').forEach(function (k) {
    k.addEventListener('click', function () { kopieren($(k.getAttribute('data-sd-kopieren')).textContent.trim(), k); });
  });

  // Hinweis zur Spendenbescheinigung
  if (spende.bescheinigung === true || spende.bescheinigung === false) {
    var h = $('sd-bescheinigung');
    h.textContent = spende.bescheinigung
      ? 'Deine Spendenbescheinigung schicken wir dir per E-Mail zu.'
      : 'Du hast keine Spendenbescheinigung angefordert. Falls du doch eine brauchst, antworte einfach auf unsere Dankesmail.';
    h.hidden = false;
  }

  // Weitersagen
  // Link zur Seite, von der die Person kam (Marko 01.12.2026)
  var link = 'https://basketball-loewen.com/' + (vonLp ? 'trainieren/loewenpark-spenden.html' : 'spenden.html') + '?ref=weitersagen';
  $('sd-text').value = (lp ? 'Ich habe gerade für den LÖWENPARK gespendet. Mach mit!' : 'Ich habe gerade an die Basketball Löwen Erfurt gespendet. Mach mit!') + '\n' + link;
  var betreff = lp ? 'Ich habe für den LÖWENPARK gespendet' : 'Ich habe an die Basketball Löwen gespendet';
  function text() { return $('sd-text').value.trim(); }
  function zaehlen(art) {
    if (window.goatcounter && window.goatcounter.count) window.goatcounter.count({ path: 'spende-weitersagen-' + art, title: 'Spende weitergesagt', event: true });
  }
  function links() {
    $('sd-whatsapp').href = 'https://wa.me/?text=' + encodeURIComponent(text());
    $('sd-mail').href = 'mailto:?subject=' + encodeURIComponent(betreff) + '&body=' + encodeURIComponent(text());
  }
  $('sd-text').addEventListener('input', links);
  links();
  $('sd-whatsapp').addEventListener('click', function () { zaehlen('whatsapp'); });
  $('sd-mail').addEventListener('click', function () { zaehlen('mail'); });
  $('sd-kopieren').addEventListener('click', function () { kopieren(text(), this); zaehlen('kopieren'); });
  // Am Handy: Teilen-Menü des Telefons als Hauptknopf, WhatsApp dann als Nebenknopf
  if (navigator.share && /Mobi|Android|iPhone|iPad/i.test(navigator.userAgent)) {
    $('sd-teilen').hidden = false;
    $('sd-whatsapp').classList.replace('btn-primary', 'btn-ghost');
    $('sd-teilen').addEventListener('click', function () {
      navigator.share({ text: text() }).then(function () { zaehlen('teilen'); }, function () {});
    });
  }

  // Weiter
  if (vonLp) { $('sd-zurueck').href = '/trainieren/loewenpark-spenden.html#wunschliste'; $('sd-zurueck').textContent = 'Zur Wunschliste'; }
})();
