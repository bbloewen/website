/* Community-Events-Kacheln: rendert Events aus /data/community-events.json
   (per Notion-Sync gefüllt, s. n8n-Workflow "Website: Community-Events abrufen").
   Kacheln stehen chronologisch aufsteigend im DOM (älteste zuerst); direkt nach
   dem Rendern wird der Slider so weit nach rechts gescrollt, dass das nächste
   anstehende Event die erste sichtbare Kachel ist — vergangene Events bleiben
   drin, sind aber nur noch über den Pfeil nach links erreichbar. */
function initCommunityEvents(containerId, jsonPath) {
  var container = document.getElementById(containerId);
  if (!container) return;
  var track = container.querySelector('.news-slider-track');
  var prevBtn = container.querySelector('[data-gallery-prev]');
  var nextBtn = container.querySelector('[data-gallery-next]');

  var CATEGORY_ICON = {
    'Straßenfest': { icon: 'flag', tint: 'tint-blue' },
    'Turnier': { icon: 'trophy', tint: 'tint-orange' },
    'Vereinsfest': { icon: 'party-popper', tint: 'tint-violet' },
    'Auswärtsspieltag': { icon: 'bus', tint: 'tint-orange' },
    'Fan-Event': { icon: 'bus', tint: 'tint-orange' },
    'Netzwerk': { icon: 'handshake', tint: 'tint-blue' },
    'Fortbildung': { icon: 'graduation-cap', tint: 'tint-violet' }
  };
  var FALLBACK_DESCRIPTION = 'Die Basketball Löwen Erfurt sind mit dabei — Details folgen in Kürze.';

  function berlinParts(date) {
    var fmt = new Intl.DateTimeFormat('de-DE', {
      timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hour12: false
    });
    var parts = {};
    fmt.formatToParts(date).forEach(function (p) { parts[p.type] = p.value; });
    return parts;
  }

  function dateLabel(ev) {
    var start = new Date(ev.start);
    var weekday = new Intl.DateTimeFormat('de-DE', { timeZone: 'Europe/Berlin', weekday: 'short' }).format(start);
    var p = berlinParts(start);
    var dateText = weekday + ', ' + p.day + '.' + p.month + '.' + p.year.slice(2);
    if (!ev.isDatetime) return dateText;
    var startTime = p.hour + ':' + p.minute;
    var endTime = '';
    if (ev.end) {
      var ende = new Date(ev.end), pe = berlinParts(ende);
      /* Mehrere Tage: "Sa, 19.12.26, 12:30 Uhr bis So, 20.12.26, 18:00 Uhr" */
      if (pe.day + pe.month + pe.year !== p.day + p.month + p.year) {
        return dateText + ', ' + startTime + ' Uhr bis ' + new Intl.DateTimeFormat('de-DE', { timeZone: 'Europe/Berlin', weekday: 'short' }).format(ende) + ', ' + pe.day + '.' + pe.month + '.' + pe.year.slice(2) + ', ' + pe.hour + ':' + pe.minute + ' Uhr';
      }
      endTime = '–' + pe.hour + ':' + pe.minute;
    }
    return dateText + ', ' + startTime + endTime + ' Uhr';
  }

  function calendarLink(ev) {
    var start = new Date(ev.start);
    var p = berlinParts(start);
    var startStr, endStr;
    if (ev.isDatetime) {
      startStr = p.year + p.month + p.day + 'T' + p.hour + p.minute + '00';
      var pe = ev.end ? berlinParts(new Date(ev.end)) : p;
      endStr = pe.year + pe.month + pe.day + 'T' + pe.hour + pe.minute + '00';
    } else {
      startStr = p.year + p.month + p.day;
      endStr = p.year + p.month + p.day;
    }
    var params = new URLSearchParams({
      action: 'TEMPLATE',
      text: ev.name,
      dates: startStr + '/' + endStr,
      location: ev.location || '',
      ctz: 'Europe/Berlin'
    });
    return 'https://calendar.google.com/calendar/render?' + params.toString();
  }

  function cardHTML(ev) {
    var cat = CATEGORY_ICON[ev.category] || { icon: 'calendar', tint: 'tint-neutral' };
    // .card-media (Icon-Fallback) ist per Basis-CSS 140px hoch, .card-media-photo
    // 180px -- ohne diese Angleichung springt das Kachel-Layout je nachdem, ob ein
    // Event ein Hero-Image hat oder nicht.
    // Court-Hunt-Spot-Hinweis als schraeges Eckband ueber dem Bild statt als
    // Pillen-Badge im Kartentext -- kuerzerer Text, aber weiterhin ein Link
    // zum Freiplatz (Marko, 18.09.2026).
    var courtHuntRibbon = (ev.courtHunt && ev.spotSlug)
      ? '<div class="ribbon-corner"><a class="card-media-ribbon" href="/trainieren/freiplatz.html?platz=' + encodeURIComponent(ev.spotSlug) + '">Court-Hunt-Spot</a></div>'
      : '';
    var mediaHTML = ev.heroImage
      ? '<div class="card-media card-media-photo" style="height:180px"><img src="' + ev.heroImage + '" alt="' + (ev.name || '').replace(/"/g, '&quot;') + '" loading="lazy" />' + courtHuntRibbon + '</div>'
      : '<div class="card-media ' + cat.tint + '" style="height:180px"><i data-lucide="' + cat.icon + '" class="icon-32"></i>' + courtHuntRibbon + '</div>';
    // Land am Ende der Adresse weglassen (immer Deutschland) und die Postleitzahl
    // vor "Erfurt" (fast alle Orte) -- nur fuer die Anzeige, der volle Adressstring
    // (mit Land und PLZ) bleibt fuer den Maps-Link erhalten. Zusammen mit dem
    // CSS-Ellipsis auf .card-location-text bleibt die Zeile immer einzeilig.
    var displayLocation = (ev.location || '')
      .replace(/,\s*(Deutschland|Germany)$/, '')
      .replace(/\b\d{5}\s+(Erfurt)\b/, '$1');
    // "Online" ist kein Ort mit Maps-Link, sondern ein reiner Hinweis (z.B.
    // Erfurt-Crowd-Seminar per Videocall) -- eigenes Icon, kein <a>.
    var locationHTML = ev.location === 'Online'
      ? '<span class="t-caption card-location" style="display:flex;align-items:center;gap:4px;margin:0 0 10px;color:var(--text-muted)"><i data-lucide="map-pin" class="icon-12"></i> <span class="card-location-text">Online</span></span>'
      : ev.location
        ? '<a class="t-caption card-location" style="display:flex;align-items:center;gap:4px;margin:0 0 10px;color:var(--text-muted)" href="https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(ev.location) + '" target="_blank" rel="noopener"><i data-lucide="map-pin" class="icon-12"></i> <span class="card-location-text">' + displayLocation + '</span></a>'
        : '';
    // „Offen für“ (Marko 02.12.2026): Zielgruppe als eigene Zeile unter dem Ort, gepflegt an der
    // Veranstaltung in Löwen OS 305 (z. B. „Offen für alle“, „Offen für Mitglieder“, „Auf Einladung“).
    // Steht schon „Offen für“, „Auf Einladung“ oder „willkommen“ im Text, kommt kein Vorsatz davor.
    var offen = String(ev.offenFuer || '').trim();
    var offenText = /^(offen f\u00fcr|offen fuer|auf einladung|alle willkommen|nur )/i.test(offen) || /willkommen/i.test(offen) ? offen : 'Offen für: ' + offen;
    var offenHTML = offen
      ? '<span class="t-caption card-offen" style="display:flex;align-items:center;gap:4px;margin:-6px 0 10px;color:var(--text-muted)"><i data-lucide="users" class="icon-12"></i> <span>' + offenText.replace(/</g, '&lt;') + '</span></span>'
      : '';
    var description = ev.description || FALLBACK_DESCRIPTION;
    // Optionaler Link zur Veranstaltungsseite des Veranstalters (nicht bei uns
    // organisiert, z.B. Christophoruswerk-Jahresfest) -- neuer Tab.
    var urlHTML = ev.url
      ? '<a class="card-link mt-2" href="' + ev.url + '" target="_blank" rel="noopener">Mehr erfahren <i data-lucide="arrow-right" class="icon-14"></i></a>'
      : '';
    return (
      '<div class="card hoverable camp-slider-card" data-start="' + ev.start + '" data-end="' + (ev.end || '') + '">' +
        mediaHTML +
        '<div class="card-body">' +
          // Eventname ist die eigentliche Ueberschrift der Kachel (h3) --
          // Datum/Zeit ist nur ein Hinweis-Label davor, nicht umgekehrt.
          // Gleiche Rollenverteilung wie bei den Court-Hunt-Spot-Kacheln auf
          // freiplaetze.html (dort traegt .card-label auch nur "Vorbei"/
          // Status, nicht den Eventnamen) -- vorher war es auf dieser Seite
          // seitenverkehrt, was echten Content aus der SEO-relevanten
          // Ueberschrift verdraengt hat (Marko, 18.09.2026: "SEO pruefen").
          '<span class="card-label" style="display:flex;align-items:center;gap:8px">' + dateLabel(ev) +
            ' <a href="' + calendarLink(ev) + '" target="_blank" rel="noopener" title="In Kalender eintragen" style="display:inline-flex;color:var(--color-brand-orange-text)"><i data-lucide="calendar-plus" class="icon-18"></i></a>' +
          '</span>' +
          '<h3>' + ev.name + '</h3>' +
          locationHTML +
          offenHTML +
          '<p>' + description + '</p>' +
          urlHTML +
        '</div>' +
      '</div>'
    );
  }

  fetch(jsonPath || '/data/community-events.json').then(function (r) { return r.json(); }).then(function (data) {
    var events = (data && data.events) || [];
    if (!events.length) return;

    events = events.slice().sort(function (a, b) { return new Date(a.start) - new Date(b.start); });
    track.innerHTML = events.map(cardHTML).join('');
    if (window.lucide) lucide.createIcons();

    // Auf das naechste anstehende ODER laufende Event scrollen: massgeblich ist
    // immer das Tagesende, nie die genaue Endzeit -- ein Event von heute soll
    // den ganzen Tag ueber die aktuelle Kachel bleiben, auch nachdem seine
    // Uhrzeit vorbei ist (Website-Feedback MF, 18.09.2026: "nicht nur bis zum
    // Ende des Events... den ganzen Tag"). Vorher fiel ein Event schon
    // waehrend des Tages raus, sobald seine Endzeit erreicht war.
    var now = new Date();
    var cards = Array.prototype.slice.call(track.querySelectorAll('.camp-slider-card'));
    var nextCard = cards.find(function (c) {
      var start = new Date(c.getAttribute('data-start'));
      var endOfStartDay = new Date(start.getFullYear(), start.getMonth(), start.getDate(), 23, 59, 59, 999);
      return endOfStartDay >= now;
    }) || cards[cards.length - 1];
    // .news-slider-track hat scroll-behavior:smooth per CSS -- eine direkte
    // scrollLeft-Zuweisung wuerde dadurch animiert statt sofort springen.
    // behavior:'instant' erzwingt den sofortigen Sprung beim ersten Rendern.
    if (nextCard) track.scrollTo({ left: nextCard.offsetLeft, behavior: 'instant' });

    if (prevBtn) prevBtn.addEventListener('click', function () { track.scrollBy({ left: -400, behavior: 'smooth' }); });
    if (nextBtn) nextBtn.addEventListener('click', function () { track.scrollBy({ left: 400, behavior: 'smooth' }); });
  });
}
