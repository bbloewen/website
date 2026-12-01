/* Konfettiregen im Hero (Dankesseite der Löwenpark-Spendenaktion, Wunsch Marko 01.12.2026).
   Einbau: <section class="hero-photo …" data-konfetti> und dieses Skript am Seitenende.
   Das Skript legt ein Canvas über das Hero-Foto (Klasse .konfetti-canvas, Lage direkt am Element),
   lässt einmalig rund sechs Sekunden Konfetti fallen, leert das Canvas
   und nimmt es wieder aus der Seite. Kein Dauer-Loop, keine Fremdbibliothek.
   prefers-reduced-motion: keine Bewegung, stattdessen einmal gezeichnetes, ruhiges Konfetti,
   das die Textzeilen des Heros ausspart.
   Farben wie im Mailbild (tools/build-konfetti-bild.py): Orange, helles Orange, Weiß, Blau, Dunkelviolett. */
(function () {
  var FARBEN = ['#E5710B', '#E5710B', '#E5710B', '#F6BE86', '#F6BE86', '#FFFFFF', '#FFFFFF', '#0028AA', '#0028AA', '#1E2064'];
  var DAUER = 6000;        // ms, danach ist das Canvas leer und entfernt
  var AUSBLENDEN = 900;    // ms, sanftes Ausblenden am Ende
  var STARTFENSTER = 3200; // ms, in dieser Zeit starten die Teile oben

  // kleiner Zufallsgenerator mit festem Startwert: das ruhige Bild sieht nach jedem Neuzeichnen gleich aus
  function generator(seed) {
    var a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      var t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function teil(z) {
    var lang = 8 + z() * 8;
    return {
      u: z(),                                   // Lage in der Breite, 0 bis 1
      rund: z() < 0.28,
      lang: lang,
      breit: lang * (0.35 + z() * 0.3),
      farbe: FARBEN[Math.floor(z() * FARBEN.length)],
      winkel: z() * Math.PI * 2,
      dreh: (z() - 0.5) * 7,                    // Drehung in rad pro Sekunde
      kipp: z() * Math.PI * 2,
      kippTempo: 3 + z() * 5,
      schwung: 8 + z() * 22,                    // seitliches Pendeln in px
      schwungTempo: 1 + z() * 1.8,
      tempo: 0.26 + z() * 0.3,                  // Fallweg je Sekunde als Anteil der Hero-Höhe
      start: z() * STARTFENSTER,
      v: z()                                    // Lage in der Höhe (nur ruhiges Bild)
    };
  }

  function zeichne(ctx, p, x, y, winkel, kipp) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(winkel);
    ctx.fillStyle = p.farbe;
    if (p.rund) {
      ctx.beginPath();
      ctx.arc(0, 0, p.breit * 0.6, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.scale(1, kipp);
      ctx.fillRect(-p.lang / 2, -p.breit / 2, p.lang, p.breit);
    }
    ctx.restore();
  }

  function einbauen(hero) {
    var canvas = document.createElement('canvas');
    canvas.className = 'konfetti-canvas';
    // Lage direkt am Element: so hängt das Konfetti nicht an einem frischen Stand von site.css im Browser-Cache
    canvas.style.cssText = 'position:absolute;top:0;left:0;width:100%;height:100%;z-index:1;pointer-events:none;border-radius:inherit';
    canvas.setAttribute('aria-hidden', 'true');
    hero.insertBefore(canvas, hero.firstChild);
    var ctx = canvas.getContext && canvas.getContext('2d');
    // Ohne die Regeln aus site.css (alter Stand im Browser-Cache) läge das Canvas im Textfluss: dann lieber kein Konfetti
    if (!ctx || window.getComputedStyle(canvas).position !== 'absolute') { hero.removeChild(canvas); return; }

    var ruhig = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    var breite = 0, hoehe = 0, frame = 0, beobachter = null, fertig = false;

    function anpassen() {
      var dpr = Math.min(window.devicePixelRatio || 1, 2);
      breite = hero.clientWidth; hoehe = hero.clientHeight;
      canvas.width = Math.round(breite * dpr); canvas.height = Math.round(hoehe * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      if (ruhig) ruhigesBild();
    }

    // Ruhiges Bild: oben dichter, die Textzeilen bleiben frei
    function ruhigesBild() {
      var z = generator(305), n = Math.max(36, Math.min(110, Math.round(breite / 11)));
      var basis = hero.getBoundingClientRect(), frei = [];
      Array.prototype.forEach.call(hero.querySelectorAll('.container h1, .container p, .container .eyebrow, .container a'), function (el) {
        var r = el.getBoundingClientRect();
        frei.push({ l: r.left - basis.left - 10, r: r.right - basis.left + 10, o: r.top - basis.top - 8, u: r.bottom - basis.top + 8 });
      });
      ctx.clearRect(0, 0, breite, hoehe);
      for (var i = 0; i < n; i++) {
        var p = teil(z), x = p.u * breite, y = Math.pow(p.v, 2.2) * hoehe;
        var imText = frei.some(function (f) { return x > f.l && x < f.r && y > f.o && y < f.u; });
        if (!imText) zeichne(ctx, p, x, y, p.winkel, 0.55 + 0.45 * Math.abs(Math.cos(p.kipp)));
      }
    }

    function aufraeumen() {
      fertig = true;
      if (frame) window.cancelAnimationFrame(frame);
      if (beobachter) beobachter.disconnect();
      window.removeEventListener('resize', anpassen);
      ctx.clearRect(0, 0, breite, hoehe);
      if (canvas.parentNode) canvas.parentNode.removeChild(canvas);
    }

    function regen() {
      var z = generator((Date.now() & 0xffff) + 1), teile = [];
      var n = Math.max(70, Math.min(220, Math.round(breite / 5)));
      for (var i = 0; i < n; i++) teile.push(teil(z));
      var zeit = 0, zuletzt = 0;
      function bild(jetzt) {
        if (fertig) return;
        // Zeit läuft nur, solange gezeichnet wird: ein Tab im Hintergrund verpasst den Regen nicht
        if (zuletzt) zeit += Math.min(50, jetzt - zuletzt);
        zuletzt = jetzt;
        if (zeit >= DAUER) { aufraeumen(); return; }
        ctx.clearRect(0, 0, breite, hoehe);
        ctx.globalAlpha = Math.min(1, (DAUER - zeit) / AUSBLENDEN);
        for (var i = 0; i < teile.length; i++) {
          var p = teile[i], t = (zeit - p.start) / 1000;
          if (t < 0) continue;
          var y = -16 + t * p.tempo * hoehe;
          if (y > hoehe + 16) continue;
          zeichne(ctx, p, p.u * breite + Math.sin(t * p.schwungTempo + p.kipp) * p.schwung, y, p.winkel + t * p.dreh, Math.cos(p.kipp + t * p.kippTempo));
        }
        frame = window.requestAnimationFrame(bild);
      }
      frame = window.requestAnimationFrame(bild);
    }

    anpassen();
    if (window.ResizeObserver) { beobachter = new ResizeObserver(anpassen); beobachter.observe(hero); }
    else window.addEventListener('resize', anpassen);
    if (ruhig) {
      // Schrift lädt nach und verschiebt die Zeilen: danach einmal neu zeichnen
      if (document.fonts && document.fonts.ready) document.fonts.ready.then(function () { if (!fertig) anpassen(); });
    } else if (window.requestAnimationFrame) regen();
    else aufraeumen();
  }

  function start() {
    var hero = document.querySelector('[data-konfetti]');
    if (hero) einbauen(hero);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
