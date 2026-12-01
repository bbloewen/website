/* Kurzbewerbung auf club/jobs.html (Marko 01.12.2026): einfaches Formular statt Anschreiben, geht per Mail an Marko.
   Nutzt den Webhook des Kontaktformulars (n8n „Website: Kontaktformular an info@ weiterleiten“, v8XPxKoaZnoADkou):
   Betreff beginnt mit „Bewerbung:“, der Workflow schickt solche Nachrichten an Marko statt an info@.
   Spam-Schutz wie dort: Feld „firma“ als Falle, Mindestzeit auf der Seite, Rate-Limit je IP. */
(function () {
  var form = document.getElementById('bewerbung-form');
  if (!form) return;
  var geladen = Date.now();
  var status = document.getElementById('bewerbung-status');
  var knopf = form.querySelector('button[type="submit"]');
  var $ = function (id) { return document.getElementById(id); };

  function zeige(text, art) { status.textContent = text; status.className = 'form-status visible ' + art; }

  form.addEventListener('submit', function (e) {
    e.preventDefault();
    if (!form.checkValidity()) { form.reportValidity(); return; }
    var art = (form.querySelector('input[name="bw-art"]:checked') || {}).value || 'egal';
    var zeiten = Array.prototype.map.call(form.querySelectorAll('input[name="bw-zeit"]:checked'), function (c) { return c.value; });
    var vorname = $('bw-vorname').value.trim(), nachname = $('bw-nachname').value.trim();
    var nachricht = 'Stelle: Hausmeister / Reinigungskraft (m/w/d) im LÖWENPARK\n' +
      'Telefon: ' + $('bw-telefon').value.trim() + '\n' +
      'E-Mail: ' + ($('bw-email').value.trim() || '(nicht angegeben)') + '\n' +
      'Minijob oder Teilzeit: ' + (art === 'egal' ? 'beides möglich' : art) + '\n' +
      'Kann: ' + (zeiten.length ? zeiten.join(', ') : '(nichts angekreuzt)') + '\n\n' +
      ($('bw-nachricht').value.trim() || '(keine weitere Nachricht)');
    knopf.disabled = true;
    zeige('Wird gesendet …', 'success');
    fetch('https://ticketing.basketball-loewen.com/webhook/kontaktformular', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        betreff: 'Bewerbung: Hausmeister / Reinigungskraft LÖWENPARK',
        name: (vorname + ' ' + nachname).trim(), vorname: vorname, nachname: nachname,
        email: $('bw-email').value.trim(), telefon: $('bw-telefon').value.trim(),
        nachricht: nachricht, firma: $('bw-firma').value, elapsedMs: Date.now() - geladen
      })
    }).then(function (r) { return r.json(); }).then(function (j) {
      if (!j || !j.ok) throw new Error('nicht ok');
      form.querySelectorAll('input, textarea, button').forEach(function (el) { el.disabled = true; });
      zeige('Danke, ' + vorname + '! Deine Bewerbung ist angekommen. Wir melden uns bei dir.', 'success');
      if (window.goatcounter && window.goatcounter.count) window.goatcounter.count({ path: 'bewerbung-hausmeister', title: 'Bewerbung gesendet', event: true });
    }).catch(function () {
      knopf.disabled = false;
      zeige('Das hat leider nicht geklappt. Versuch es bitte gleich noch einmal oder schreib an jobs@basketball-loewen.com.', 'error');
    });
  });
})();
