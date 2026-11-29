/* Löwen-Post (Newsletter) auf Bestätigungs- und Danke-Ansichten (Marko 29.11.2026)
   „Newsletter kommt immer auf die Bestätigungsseite, und dort ist alles vorausgefüllt und mit einem Haken versehen.“
   „Der Name sollte noch erwähnt sein … Löwen-Post“; auf der Danke-Seite kein Auf- und Zuklappen: die Box steht fest da.
   Gebrauch: LoewenNewsletter.anbieten(behaelter, { vorname, email, sie: false, quelle: '…' })
   - Haken „Löwen-Post abonnieren“ (gesetzt, abwählbar), Vorname und E-Mail (vorausgefüllt, änderbar), Knopf „Löwen-Post abonnieren“
     (ohne Haken ausgegraut)
   - schickt dieselbe Anmeldung wie news/newsletter/ (Webhook newsletter-anmeldung, Double-Opt-in mit Bestätigungsmail)
   - danach steht an derselben Stelle die Bitte, die E-Mail zu bestätigen; man bleibt auf der Seite. */
(function () {
  'use strict';
  var URL_ANMELDUNG = 'https://ticketing.basketball-loewen.com/webhook/newsletter-anmeldung';
  var geladen = Date.now();
  var CSS = '.nlb{border:1px solid #c9d3e3;background:#f5f8fc;border-radius:14px;padding:14px 16px;margin:14px auto 0;max-width:520px;text-align:left;font-size:15px;line-height:1.5;color:#1f2430}' +
    '.nlb-haken{display:flex;gap:10px;align-items:flex-start;font-weight:600;cursor:pointer}.nlb-haken input{width:20px;height:20px;margin-top:2px;flex:none}' +
    '.nlb-text{font-size:13px;color:#566178;margin:4px 0 10px 30px}.nlb-felder{display:flex;gap:8px;flex-wrap:wrap;margin:0 0 10px 30px}' +
    '.nlb-felder label{display:flex;flex-direction:column;font-size:12px;color:#566178;flex:1 1 160px}.nlb-felder input{min-height:40px;border:1px solid #c5ccd8;border-radius:8px;padding:6px 10px;font-size:15px;margin-top:2px}' +
    '.nlb-aus .nlb-felder,.nlb-aus .nlb-text{opacity:.45}.nlb-knopf{display:block;width:100%;min-height:46px;border:0;border-radius:10px;background:#00122d;color:#fff;font-weight:700;font-size:15px;cursor:pointer}' +
    '.nlb-knopf[disabled]{opacity:.6;cursor:default}.nlb-fehler{color:#b42318;font-size:13px;margin-top:6px}.nlb-ok{font-weight:600}';
  function stil() {
    if (document.getElementById('nlb-stil')) return;
    var s = document.createElement('style'); s.id = 'nlb-stil'; s.textContent = CSS; document.head.appendChild(s);
  }
  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function mailOk(m) { return /^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(String(m || '').trim()); }
  var zaehler = 0;

  function anbieten(behaelter, opt) {
    if (!behaelter) return null;
    opt = opt || {}; stil(); zaehler++;
    var sie = !!opt.sie, id = 'nlb' + zaehler;
    var box = el('div', 'nlb'); box.setAttribute('role', 'group'); box.setAttribute('aria-label', 'Newsletter abonnieren');
    var hk = el('label', 'nlb-haken'), cb = el('input'); cb.type = 'checkbox'; cb.checked = true; cb.id = id + '-haken';
    hk.appendChild(cb); hk.appendChild(el('span', '', 'Löwen-Post abonnieren, der Newsletter der Basketball Löwen'));
    var txt = el('p', 'nlb-text', sie ? 'Spieltage, Aktionen und Neuigkeiten aus dem Verein, etwa einmal im Monat. Sie bekommen zuerst eine E-Mail zur Bestätigung und können sich jederzeit abmelden.'
      : 'Spieltage, Aktionen und Neuigkeiten aus dem Verein, etwa einmal im Monat. Du bekommst zuerst eine E-Mail zur Bestätigung und kannst dich jederzeit abmelden.');
    var felder = el('div', 'nlb-felder');
    var lv = el('label', '', 'Vorname'), iv = el('input'); iv.type = 'text'; iv.maxLength = 100; iv.autocomplete = 'given-name'; iv.value = opt.vorname || ''; lv.appendChild(iv);
    var le = el('label', '', 'E-Mail'), ie = el('input'); ie.type = 'email'; ie.maxLength = 200; ie.autocomplete = 'email'; ie.value = opt.email || ''; le.appendChild(ie);
    felder.appendChild(lv); felder.appendChild(le);
    var knopf = el('button', 'nlb-knopf'); knopf.type = 'button';
    var fehler = el('div', 'nlb-fehler'); fehler.setAttribute('role', 'alert'); fehler.hidden = true;
    box.appendChild(hk); box.appendChild(txt); box.appendChild(felder); box.appendChild(knopf); box.appendChild(fehler);
    function knopfText() { knopf.textContent = 'Löwen-Post abonnieren'; knopf.disabled = !cb.checked; box.classList.toggle('nlb-aus', !cb.checked); iv.disabled = ie.disabled = !cb.checked; }
    cb.addEventListener('change', knopfText); knopfText();
    knopf.addEventListener('click', function () {
      fehler.hidden = true;
      if (!cb.checked) return;
      var email = ie.value.trim();
      if (!mailOk(email)) { fehler.textContent = sie ? 'Bitte eine gültige E-Mail-Adresse eingeben.' : 'Bitte gib eine gültige E-Mail-Adresse ein.'; fehler.hidden = false; ie.focus(); return; }
      knopf.disabled = true; knopf.textContent = 'Einen Moment …';
      // elapsedMs: Zeit seit dem Laden der Seite (die Anmeldung prüft, dass ein Mensch die Seite benutzt hat)
      fetch(URL_ANMELDUNG, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ vorname: iv.value.trim(), email: email, firma: '', elapsedMs: Math.max(Date.now() - geladen, 0), quelle: opt.quelle || location.pathname }) })
        .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json().catch(function () { return {}; }); })
        .then(function () {
          box.innerHTML = '';
          box.appendChild(el('p', 'nlb-ok', sie ? 'Danke für Ihr Interesse an der Löwen-Post! Bitte bestätigen Sie noch die E-Mail, die wir Ihnen gerade geschickt haben.' : 'Danke für dein Interesse an der Löwen-Post! Bitte bestätige noch die E-Mail, die wir dir gerade geschickt haben.'));
          if (typeof opt.angemeldet === 'function') opt.angemeldet();
        })
        .catch(function () {
          knopf.disabled = false; knopfText();
          fehler.textContent = sie ? 'Das hat leider nicht geklappt. Sie können sich auch auf basketball-loewen.com/news/newsletter/ anmelden.' : 'Das hat leider nicht geklappt. Du kannst dich auch auf basketball-loewen.com/news/newsletter/ anmelden.';
          fehler.hidden = false;
        });
    });
    behaelter.appendChild(box);
    return box;
  }
  // nach(element, opt): Box direkt hinter einem Element (z. B. der Erfolgsmeldung eines Formulars) einmal anlegen
  function nach(element, opt) {
    if (!element || !element.parentNode) return null;
    var naechstes = element.nextElementSibling;
    if (naechstes && naechstes.hasAttribute('data-loewenpost')) return null;
    var d = document.createElement('div'); d.setAttribute('data-loewenpost', '');
    element.parentNode.insertBefore(d, element.nextSibling);
    return anbieten(d, opt);
  }
  window.LoewenNewsletter = { anbieten: anbieten, nach: nach };
})();
