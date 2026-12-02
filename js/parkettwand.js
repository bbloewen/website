/* Parkettwand als Rätsel (Marko 02.12.2026): Die ganze Wandfläche ist grau; für jede Spenderin und jeden Spender
   ab 100 € (genau ein Stück je Person) wird ein Stück eingefärbt, an einer festen zufälligen Stelle. Erst mit
   zunehmenden Spenden erkennt man, was entsteht (der Löwenkopf). Keine Nummern, die Stelle hat keine Bedeutung.
   Raster: data/parkettwand.json (tools/build-parkettwand.py), Zahl: parkettStuecke aus data/loewenpark-spendenstand.json
   (n8n „Spendenstand: bauen“). Einbau: <div data-parkettwand></div>, Zähler in [data-parkettwand-zaehler]. */
(function () {
  var ziele = document.querySelectorAll('[data-parkettwand]');
  if (!ziele.length) return;
  var FARBE = { 0: '#E3E6ED', 1: '#1E2064', 2: '#D6A360' };
  var LEER = '#E3E6ED';

  // fester Zufall: dieselbe Reihenfolge bei jedem Besuch, neue Stücke kommen dazu, alte bleiben
  function zufall(seed) {
    var a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      var t = Math.imul(a ^ (a >>> 15), a | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function laden(url) { return fetch(url, { cache: 'no-cache' }).then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); }); }

  Promise.all([laden('/data/parkettwand.json'), laden('/data/loewenpark-spendenstand.json').catch(function () { return {}; })]).then(function (r) {
    var raster = r[0], stand = r[1] || {};
    var loewe = [];
    raster.stuecke.forEach(function (s, i) { if (s[3]) loewe.push(i); });
    var z = zufall(20261202);
    for (var i = loewe.length - 1; i > 0; i--) { var j = Math.floor(z() * (i + 1)); var t = loewe[i]; loewe[i] = loewe[j]; loewe[j] = t; }
    var vergeben = Math.max(0, Math.min(loewe.length, Number(stand.parkettStuecke) || 0));
    var sichtbar = {};
    for (var k = 0; k < vergeben; k++) sichtbar[loewe[k]] = true;

    document.querySelectorAll('[data-parkettwand-zaehler]').forEach(function (el) {
      el.textContent = vergeben.toLocaleString('de-DE') + ' von ' + loewe.length.toLocaleString('de-DE') + ' Stücken vergeben';
    });

    ziele.forEach(function (ziel) {
      var c = document.createElement('canvas');
      c.setAttribute('role', 'img');
      c.setAttribute('aria-label', 'Parkettwand: ' + vergeben + ' von ' + loewe.length + ' Stücken vergeben. Was daraus wird, zeigt sich mit jeder Spende.');
      c.style.display = 'block'; c.style.width = '100%'; c.style.height = 'auto';
      ziel.appendChild(c);
      function zeichnen() {
        var b = ziel.clientWidth || 300, h = b * raster.hoehe / raster.breite, d = window.devicePixelRatio || 1;
        c.width = Math.round(b * d); c.height = Math.round(h * d);
        var g = c.getContext('2d');
        g.setTransform(d, 0, 0, d, 0, 0);
        g.clearRect(0, 0, b, h);
        var rh = h / raster.reihen, fuge = Math.max(0.4, rh * 0.12);
        raster.stuecke.forEach(function (s, idx) {
          g.fillStyle = sichtbar[idx] ? FARBE[s[3]] : LEER;
          g.fillRect(s[1] * b + fuge / 2, s[0] * rh + fuge / 2, (s[2] - s[1]) * b - fuge, rh - fuge);
        });
      }
      zeichnen();
      if (window.ResizeObserver) new ResizeObserver(zeichnen).observe(ziel); else window.addEventListener('resize', zeichnen);
    });
  }).catch(function () { /* ohne Daten bleibt der Platz leer, die Seite funktioniert weiter */ });
})();
