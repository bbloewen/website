document.addEventListener('DOMContentLoaded', function () {
  var grid = document.getElementById('trainingszeiten-grid');
  if (!grid) return;

  var TEAM_LABELS = {
    'U8mix und jünger': 'U8 mixed',
    'U8mix': 'U8 mixed',
    'U9mix': 'U9 mixed',
    'U10mix': 'U10 mixed',
    'U10mix und jünger': 'U10 mixed',
    'U10w und jünger': 'U10 weiblich',
    'U11mix': 'U11 mixed',
    'U12mix': 'U12 mixed',
    'U12m/1': 'MDL U12 männlich',
    'U12w': 'U12 weiblich',
    'U13mix': 'U13 mixed',
    'U13m': 'U13 männlich',
    'U14mix': 'U14 mixed',
    'U14m': 'U14 männlich',
    'U14w': 'U14 weiblich',
    'U15m': 'U15 männlich',
    'U17m': 'U17 männlich',
    'U16m': 'U16 männlich',
    'U16w': 'U16 weiblich',
    'U19m': 'U19 männlich',
    'U19w': 'U19 weiblich'
  };

  /* Team-Kategorie-Kürzel für den Team-Filter (dieselbe Kategorie über alle
     Vereine hinweg, z.B. "U19w" fasst BC-Erfurt- und Basketball-Löwen-Teams
     zusammen) — bewusst kompakt ("mix" statt "mixed", "w"/"m" klein), im
     Unterschied zur ausgeschriebenen Form in den Kacheln (TEAM_LABELS). */
  var TEAM_KEY = {
    'U8mix und jünger': 'U8mix',
    'U8mix': 'U8mix',
    'U9mix': 'U9mix',
    'U10mix': 'U10mix',
    'U10mix und jünger': 'U10mix',
    'U10w und jünger': 'U10w',
    'U11mix': 'U11mix',
    'U12mix': 'U12mix',
    'U12m/1': 'U12m',
    'U12w': 'U12w',
    'U13mix': 'U13mix',
    'U13m': 'U13m',
    'U14mix': 'U14mix',
    'U14m': 'U14m',
    'U14w': 'U14w',
    'U15m': 'U15m',
    'U16m': 'U16m',
    'U16w': 'U16w',
    'U19m': 'U19m',
    'U19w': 'U19w',
    // Landesliga Herren 2/3 bleiben als eigene Kachel sichtbar (Team-Label,
    // TEAM_LABELS-Fallback = g.team), teilen sich im Team-Filter aber eine
    // gemeinsame Option "Landesliga Herren" -- Auswahl zeigt dann beide Kacheln.
    'Landesliga Herren 2': 'Landesliga Herren',
    'Landesliga Herren 3': 'Landesliga Herren'
  };

  /* Beschriftung im Team-Filter-Dropdown -- anders als TEAM_LABELS (Schluessel
     = rohes team-Feld, z.B. "U12m/1") ist das hier nach TEAM_KEY-Werten
     beschriftet (dem, was tatsaechlich im Dropdown als value/alleTeams landet,
     z.B. "U12m"), damit auch zusammengefasste Kategorien (Landesliga Herren)
     eine Beschriftung haben. */
  var FILTER_LABELS = {
    'U8mix': 'U8 mixed', 'U9mix': 'U9 mixed', 'U10mix': 'U10 mixed', 'U10w': 'U10 weiblich',
    'U11mix': 'U11 mixed', 'U12mix': 'U12 mixed', 'U12m': 'MDL U12 männlich', 'U12w': 'U12 weiblich',
    'U13mix': 'U13 mixed', 'U13m': 'U13 männlich', 'U13m-mdl': 'MDL U13 männlich',
    'U14mix': 'U14 mixed', 'U14m': 'U14 männlich', 'U14m-mdl': 'MDL U14 männlich',
    'U14w': 'U14 weiblich', 'U15m': 'U15 männlich', 'U15m-mdl': 'MDL U15 männlich',
    'U17m': 'MDL U17 männlich',
    'U16m': 'U16 männlich', 'U16w': 'U16 weiblich',
    'U19m': 'U19 männlich', 'U19w': 'U19 weiblich'
  };

  /* U13m/U14m/U15m sind Team-Schluessel, die sich unsere eigenen (verein
     "loewen") Teams mit einem Partnerverein teilen (USV Erfurt bzw. BC
     Erfurt) -- deren MDL-Zugehoerigkeit ist nicht bestaetigt (Marko,
     27.09.2026). Damit "Nur unser Team" im Filter tatsaechlich nur unser
     Team zeigt, bekommen unsere eigenen Eintraege dieser drei Kategorien
     einen eigenen, unverwechselbaren Schluessel ("-mdl"-Suffix). U12m/1 und
     U17m sind exklusiv unser Team, brauchen daher keinen Suffix. */
  var GETEILTE_KEYS = ['U13m', 'U14m', 'U15m'];
  function resolveTeamKey(g) {
    var basis = TEAM_KEY[g.team] || g.team;
    if (g.verein === 'loewen' && GETEILTE_KEYS.indexOf(basis) !== -1) return basis + '-mdl';
    return basis;
  }

  var vereinLabel = {
    'bc-erfurt': 'BC Erfurt',
    'usv-erfurt': 'USV Erfurt',
    'loewinnen': 'CATL Basketball Löwinnen',
    'loewen': 'Basketball Löwen'
  };
  var vereinBadgeClass = {
    'bc-erfurt': 'team-badge-bc-erfurt',
    'usv-erfurt': 'team-badge-usv-erfurt',
    'loewinnen': 'team-badge-loewinnen',
    'loewen': 'team-badge-loewen'
  };
  /* Verlinkung der Vereins-Badges auf die jeweilige Trainingszeiten-Seite des
     Vereins — Basketball Löwen bleibt unverlinkt, das ist bereits diese Seite. */
  var vereinLink = {
    'bc-erfurt': 'https://bcerfurt.de/training',
    'usv-erfurt': 'https://usv-erfurt-basketball.de/training'
  };

  // Feste Reihenfolge der Erwachsenenteams (aelter als U19) am Ende der Team-Filter-
  // Liste -- diese Teams haben keine U-Nummer, nach der sonst sortiert wird.
  var ERWACHSENEN_TEAM_REIHENFOLGE = ['Oberliga Herren', 'Landesliga Herren', 'Damen', 'Freizeit Mixed'];

  // Adressen von der BC-Erfurt-Trainingsseite übernommen (bcerfurt.de/training),
  // damit unsere Angaben mit denen des Partnervereins übereinstimmen.
  var ORT_DISPLAY = {
    'Muldenweg (Feld 1)': 'Sporthalle Muldenweg, Kranichfelder Straße 56, 99097 Erfurt-Melchendorf',
    'Südparkhalle (Feld 1)': 'Südparkhalle, Johann-Sebastian-Bach-Straße 7, 99096 Erfurt',
    'Südparkhalle (Feld 2)': 'Südparkhalle, Johann-Sebastian-Bach-Straße 7, 99096 Erfurt',
    'Südparkhalle (Feld 3)': 'Südparkhalle, Johann-Sebastian-Bach-Straße 7, 99096 Erfurt',
    'Südparkhalle (Feld 2+3)': 'Südparkhalle, Johann-Sebastian-Bach-Straße 7, 99096 Erfurt',
    'Eugen-Richter-Halle (Feld 2)': 'Eugen-Richter-Halle, Eugen-Richter-Straße 22, 99085 Erfurt',
    'Christophorushalle': 'Christophorushalle, Spittelgartenstraße 1, 99089 Erfurt',
    'Bukarester Straße': 'Regelschule An der Geraue, Bukarester Straße 3, 99091 Erfurt',
    'Südparkhalle': 'Südparkhalle, Johann-Sebastian-Bach-Straße 7, 99096 Erfurt',
    'Riethsporthalle (Feld 1)': 'Riethsporthalle, Essener Straße 20, 99089 Erfurt',
    'Riethsporthalle (Feld 2)': 'Riethsporthalle, Essener Straße 20, 99089 Erfurt',
    'Bukarester Straße (Feld 1)': 'Regelschule An der Geraue, Bukarester Straße 3, 99091 Erfurt',
    'Südparkhalle (Feld 1+2)': 'Südparkhalle, Johann-Sebastian-Bach-Straße 7, 99096 Erfurt',
    'Ullrich-von-Hutten-Schule': 'Turnhalle Ullrich-von-Hutten-Schule, Grünstraße 9, 99084 Erfurt',
    'Domsporthalle': 'Domsporthalle, Domstraße 1C, 99084 Erfurt',
    /* Seit 01.09.2026 durch USV dazugekommen (Ausweichhallen waehrend der Sanierung
       der Universitaetssporthalle). Strasse/PLZ sind hier bewusst unvollstaendig bzw.
       ungeprueft — sie stammen nicht aus einer Primaerquelle, sondern nur aus einer
       Websuche; der Maps-Link findet die Halle auch so, die genaue Anschrift sollte
       aber noch beim Verein bestaetigt und hier nachgetragen werden. */
    'Hirnzigenweg': 'Sporthalle Gemeinschaftsschule 9, Hirnzigenweg 31, Erfurt',
    'Puschkinschule': 'Sporthalle Puschkinschule, Kartäuserstraße 50, 99084 Erfurt',
    'Europaschule': 'Turnhalle Europaschule, Erfurt'
  };

  var WOCHENTAG_INDEX = { 'So': 0, 'Mo': 1, 'Di': 2, 'Mi': 3, 'Do': 4, 'Fr': 5, 'Sa': 6 };
  var WOCHENTAG_LANG = { 'So': 'Sonntag', 'Mo': 'Montag', 'Di': 'Dienstag', 'Mi': 'Mittwoch', 'Do': 'Donnerstag', 'Fr': 'Freitag', 'Sa': 'Samstag' };
  var MONATE = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];

  /* Für die Wochentag-Sortierung zählt die Woche ab Montag (anders als
     WOCHENTAG_INDEX oben, das für die Kalenderlink-Berechnung bei So=0
     bleiben muss). */
  var WOCHENTAG_SORT_ORDER = { 'Mo': 1, 'Di': 2, 'Mi': 3, 'Do': 4, 'Fr': 5, 'Sa': 6, 'So': 7 };

  /* Sortierwert eines einzelnen Termins: Wochentag zuerst, dann Startzeit
     desselben Tages — für Teams mit mehreren Terminen zählt beim
     Wochentag-Sortieren der früheste. */
  function terminSortWert(t) {
    var tagWert = WOCHENTAG_SORT_ORDER[t.tag] || 8;
    var m = t.zeit.match(/(\d{1,2}):(\d{2})/);
    var minuten = m ? (+m[1] * 60 + +m[2]) : 0;
    return tagWert * 10000 + minuten;
  }

  /* "X und jünger" gilt nur für Teams, die selbst offen nach unten benannt sind
     (aktuell nur "U10w und jünger") — alle anderen Mehrjahrgangs-Teams zeigen
     die exakten Jahrgänge aus dem Sheet (z.B. "2008/2009/2010" bei U19), nicht
     zusammengefasst auf den jüngsten Jahrgang. */
  function jahrgangLabel(g) {
    /* "2019 und jünger" meint den AELTESTEN zugelassenen Jahrgang -- alle spaeter
       Geborenen sind eingeschlossen. Bis 01.09.2026 stand hier Math.max, das ergab
       aus jahre [2019,2020,2021] die Angabe "2021 und jünger" und schloss damit
       genau die Kinder aus, fuer die das Team gedacht ist. */
    if (g.team.indexOf('und jünger') !== -1) return Math.min.apply(null, g.jahre) + ' und jünger';
    return g.jahrgang;
  }

  function ortDisplay(ort) {
    return ORT_DISPLAY[ort] || ort;
  }

  function mapsLink(ort) {
    return 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(ortDisplay(ort));
  }

  var pad2 = SiteUtils.pad2;
  var gcalStamp = SiteUtils.gcalStamp;

  function nextWeekday(tag) {
    var target = WOCHENTAG_INDEX[tag];
    var now = new Date();
    var diff = (target - now.getDay() + 7) % 7;
    return new Date(now.getFullYear(), now.getMonth(), now.getDate() + diff);
  }

  function calendarLink(tag, zeit, titel, ort) {
    var m = zeit.match(/(\d{1,2}):(\d{2}).*?(\d{1,2}):(\d{2})/);
    if (!m) return null;
    var day = nextWeekday(tag);
    var start = new Date(day.getFullYear(), day.getMonth(), day.getDate(), +m[1], +m[2]);
    var end = new Date(day.getFullYear(), day.getMonth(), day.getDate(), +m[3], +m[4]);
    var params = {
      action: 'TEMPLATE',
      text: titel,
      dates: gcalStamp(start) + '/' + gcalStamp(end),
      details: 'Training der Basketball Löwen Erfurt.',
      location: ortDisplay(ort),
      recur: 'RRULE:FREQ=WEEKLY',
      ctz: 'Europe/Berlin'
    };
    return 'https://calendar.google.com/calendar/render?' + new URLSearchParams(params).toString();
  }

  /* Konkretes Datum des nächsten passenden Wochentags (z.B. "Dienstag, 25.
     August 2026"), damit die vorausgefüllte Nachricht nicht nur den
     Wochentag, sondern ein echtes Datum zum ausgewählten Probetraining-Termin
     enthält. */
  function naechstesDatumText(tag) {
    var d = nextWeekday(tag);
    return WOCHENTAG_LANG[tag] + ', ' + d.getDate() + '. ' + MONATE[d.getMonth()] + ' ' + d.getFullYear();
  }

  function probetrainingLink(teamName, jahrgang, verein, termin) {
    var betreff = 'Probetraining-Anfrage: ' + teamName + ' (' + jahrgang + ')';
    var terminZeile = '';
    if (termin) {
      terminZeile = '\n\nWir möchten am ' + naechstesDatumText(termin.tag) + ' (' + termin.zeit + ') bei ' + ortDisplay(termin.ort) + ' zum Probetraining kommen.';
    }
    var nachricht = 'Hallo,\n\nwir interessieren uns für ein Probetraining bei ' + teamName +
      ' (' + jahrgang + ', ' + vereinLabel[verein] + ').' + terminZeile + '\n\nBitte meldet euch bei uns.\n\nViele Grüße';
    var params = new URLSearchParams({ betreff: betreff, nachricht: nachricht });
    return '/kontakt.html?' + params.toString();
  }

  /* "MDL" nur vor unseren EIGENEN Teams (verein "loewen") -- der Team-Schluessel
     ist teils mit Partnervereinen geteilt (z.B. "U13m" auch bei USV Erfurt),
     deren MDL-Zugehoerigkeit nicht bestaetigt ist. Ausnahme U12m/1: dieser
     Schluessel gehoert exklusiv uns, das Praefix steckt daher schon fest in
     TEAM_LABELS und wird hier nicht doppelt vorangestellt. */
  function teamNameMitMdlPraefix(g) {
    var basis = TEAM_LABELS[g.team] || g.team;
    if (g.verein === 'loewen' && basis.indexOf('MDL') !== 0) return 'MDL ' + basis;
    return basis;
  }

  /* Flache Liste aller einzelnen Trainingstermine (ein Eintrag pro Team+Tag),
     Grundlage für die Wochentag-/Halle-Gruppierung. Teams ohne Termine
     ("Zeiten folgen in Kürze") haben keinen Tag/keine Halle, zum Gruppieren
     zu gehören, und bleiben daher nur im Team-Modus sichtbar. */
  function buildSessions(gruppen) {
    var sessions = [];
    gruppen.forEach(function (g) {
      if (!g.termine || !g.termine.length) return;
      var teamName = teamNameMitMdlPraefix(g);
      var jahrgang = jahrgangLabel(g);
      var teamKey = resolveTeamKey(g);
      g.termine.forEach(function (t) {
        sessions.push({
          teamName: teamName, jahrgang: jahrgang, teamKey: teamKey,
          verein: g.verein, jahre: g.jahre, trainer: g.trainer,
          tag: t.tag, zeit: t.zeit, ort: t.ort,
          bestaetigt: g.bestaetigt !== false,
          termin: t
        });
      });
    });
    return sessions;
  }

  var UNBESTAETIGT_BADGE = '<span class="training-unconfirmed-badge">noch nicht bestätigt</span>';

  function zeitLinkHTML(tag, zeit, vorbehaltlich, titel, ort, mitTag, unbestaetigt) {
    var cal = calendarLink(tag, zeit, titel, ort);
    var zeitText = (mitTag ? tag + ' ' : '') + zeit;
    if (vorbehaltlich) zeitText += ' (' + vorbehaltlich + ')';
    var cls = 'training-slot-zeit' + (unbestaetigt ? ' training-slot-zeit-unbestaetigt' : '');
    return cal
      ? '<a class="' + cls + '" href="' + cal + '" target="_blank" rel="noopener" title="Zum Kalender hinzufügen"><i data-lucide="calendar-plus" class="icon-14"></i><span>' + zeitText + '</span></a>'
      : '<div class="' + cls + '"><span>' + zeitText + '</span></div>';
  }

  function vereinBadgeHTML(verein) {
    return vereinLink[verein]
      ? '<a class="team-badge ' + vereinBadgeClass[verein] + '" href="' + vereinLink[verein] + '" target="_blank" rel="noopener">' + vereinLabel[verein] + '</a>'
      : '<span class="team-badge ' + vereinBadgeClass[verein] + '">' + vereinLabel[verein] + '</span>';
  }

  /* Eine Zeile je Trainingstermin für den Wochentag-/Halle-Modus — anders als
     cardHTML() (eine Box je Team) landen hier Zeit+Team in der Zeile selbst,
     weil die Box-Überschrift der Wochentag bzw. die Halle ist, nicht mehr das
     Team. Im Wochentag-Modus steht der Ort noch mit in der Zeile (eine
     Wochentag-Box mischt mehrere Hallen); im Halle-Modus nicht mehr (die
     Halle steht schon in der Box-Überschrift), dafür der Tag mit in der Zeit. */
  function sessionRowHTML(s, modus) {
    var titel = s.teamName + ' (' + s.jahrgang + ')';
    var mitTag = modus === 'halle';
    var unbestaetigt = s.bestaetigt === false;
    var zeitHTML = zeitLinkHTML(s.tag, s.zeit, s.vorbehaltlich, titel, s.ort, mitTag, unbestaetigt);
    var ortLine = modus === 'wochentag'
      ? '<div class="training-slot-ort"><i data-lucide="map-pin" class="icon-14"></i><a href="' + mapsLink(s.ort) + '" target="_blank" rel="noopener">' + ortDisplay(s.ort) + '</a></div>'
      : '';
    var probLink = s.verein !== 'loewen' ? '<a class="training-row-probetraining" href="' + probetrainingLink(s.teamName, s.jahrgang, s.verein, s.termin) + '">Probetraining vereinbaren</a>' : '';
    return (
      '<div class="training-session-row" data-verein="' + s.verein + '" data-jahre="' + s.jahre.join(',') + '" data-team="' + s.teamKey + '">' +
        '<div>' +
          '<div class="training-session-team">' + zeitHTML + '<span>· ' + s.teamName + ' <span class="training-row-jahrgang">(' + s.jahrgang + ')</span></span>' + (unbestaetigt ? UNBESTAETIGT_BADGE : '') + '</div>' +
          ortLine +
        '</div>' +
        '<div class="training-row-trainer">' +
          vereinBadgeHTML(s.verein) +
          '<div class="training-row-trainer-label">Trainer:innen:</div><div>' + (s.trainer || '') + '</div>' +
          probLink +
        '</div>' +
      '</div>'
    );
  }

  /* Gruppiert die Termine nach Wochentag oder Halle (statt nach Team) und
     baut je Gruppe eine eigene Box — auf Markos Wunsch für die Wochentag-/
     Halle-Sortierung: "eine Box pro Wochentag" bzw. "eine Box pro Halle". */
  function groupedHTML(sessions, modus) {
    var groups = {};
    var keys = [];
    sessions.forEach(function (s) {
      var key = modus === 'wochentag' ? s.tag : ortDisplay(s.ort);
      if (!groups[key]) {
        groups[key] = { label: modus === 'wochentag' ? WOCHENTAG_LANG[s.tag] : key, sessions: [] };
        keys.push(key);
      }
      groups[key].sessions.push(s);
    });
    keys.forEach(function (key) {
      groups[key].sessions.sort(function (a, b) { return terminSortWert(a.termin) - terminSortWert(b.termin); });
    });
    keys.sort(function (a, b) {
      if (modus === 'wochentag') return (WOCHENTAG_SORT_ORDER[a] || 8) - (WOCHENTAG_SORT_ORDER[b] || 8);
      return a.localeCompare(b, 'de');
    });
    return keys.map(function (key) {
      var group = groups[key];
      var rowsHTML = group.sessions.map(function (s) { return sessionRowHTML(s, modus); }).join('');
      // Im Halle-Modus ist die Box-Überschrift bereits die Adresse (key) —
      // direkt darüber auf Google Maps verlinken.
      var headerHTML = modus === 'halle'
        ? '<a class="training-group-header" href="https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(key) + '" target="_blank" rel="noopener">' + group.label + '</a>'
        : '<div class="training-group-header">' + group.label + '</div>';
      return (
        '<div class="card training-group">' +
          headerHTML +
          '<div class="training-group-rows">' + rowsHTML + '</div>' +
        '</div>'
      );
    }).join('');
  }

  function cardHTML(g) {
    var teamName = teamNameMitMdlPraefix(g);
    var jahrgang = jahrgangLabel(g);
    var titel = teamName + ' (' + jahrgang + ')';
    var unbestaetigt = g.bestaetigt === false;
    // Leistungsteams (eigene MDL-Nachwuchsteams) nehmen nicht per offenem
    // Probetraining-Kontaktformular auf, sondern über Sichtung/Trainer — daher
    // hier kein "Probetraining vereinbaren"-Link.
    var zeigeProbetraining = g.verein !== 'loewen';
    var zeitenHTML;
    if (g.termine && g.termine.length) {
      zeitenHTML = g.termine.map(function (t) {
        var zeitHTML = zeitLinkHTML(t.tag, t.zeit, t.vorbehaltlich, titel, t.ort, true, unbestaetigt);
        var ortHTML = '<div class="training-slot-ort"><i data-lucide="map-pin" class="icon-14"></i><a href="' + mapsLink(t.ort) + '" target="_blank" rel="noopener">' + ortDisplay(t.ort) + '</a></div>';
        var probLink = g.aufnahmestopp
          ? '<span class="training-row-probetraining-stop">Temporärer Aufnahmestopp</span>'
          : (zeigeProbetraining ? '<a class="training-row-probetraining" href="' + probetrainingLink(teamName, jahrgang, g.verein, t) + '">Probetraining vereinbaren</a>' : '');
        return '<div class="training-slot">' + zeitHTML + ortHTML + probLink + '</div>';
      }).join('');
    } else {
      var probLinkOhneTermin = zeigeProbetraining ? '<a class="training-row-probetraining" href="' + probetrainingLink(teamName, jahrgang, g.verein, null) + '">Probetraining vereinbaren</a>' : '';
      zeitenHTML = '<div class="training-slot"><em>' + (g.hinweis || 'Zeiten folgen in Kürze') + '</em>' + probLinkOhneTermin + '</div>';
    }
    var badgeHTML = vereinLink[g.verein]
      ? '<a class="team-badge ' + vereinBadgeClass[g.verein] + '" href="' + vereinLink[g.verein] + '" target="_blank" rel="noopener">' + vereinLabel[g.verein] + '</a>'
      : '<span class="team-badge ' + vereinBadgeClass[g.verein] + '">' + vereinLabel[g.verein] + '</span>';
    var teamKey = resolveTeamKey(g);
    return (
      '<div class="card training-row" data-verein="' + g.verein + '" data-jahre="' + g.jahre.join(',') + '" data-team="' + teamKey + '">' +
        '<div>' +
          '<div class="training-row-team">' + teamName + ' <span class="training-row-jahrgang">(' + jahrgang + ')</span>' + (unbestaetigt ? UNBESTAETIGT_BADGE : '') + '</div>' +
          '<div class="training-row-zeiten">' + zeitenHTML + '</div>' +
        '</div>' +
        '<div class="training-row-trainer">' +
          badgeHTML +
          '<div class="training-row-trainer-label">Trainer:innen:</div><div>' + (g.trainer || '') + '</div>' +
        '</div>' +
      '</div>'
    );
  }

  fetch('/data/trainingszeiten.json?v=1790863058')
    .then(function (res) { return res.json(); })
    .then(function (data) {
      // Reihenfolge = Reihenfolge im JSON: juengster Jahrgang oben, Erwachsenenteams
      // (aelter als U19) stehen dort bewusst am Ende und rutschen damit ans Ende der Liste.
      var gruppenTeamReihenfolge = data.gruppen.slice();
      var sessions = buildSessions(gruppenTeamReihenfolge);

      var alleJahre = Array.from(new Set(data.gruppen.reduce(function (acc, g) { return acc.concat(g.jahre); }, [])));
      alleJahre.sort(function (a, b) { return a - b; });
      var jahrgangSelect = document.getElementById('jahrgang-filter');
      // 2007 steht stellvertretend fuer "2007 und aelter" (die Erwachsenenteams,
      // siehe ERWACHSENEN_TEAM_REIHENFOLGE) -- im Dropdown daher als "2007+" beschriftet.
      alleJahre.forEach(function (jahr) {
        var opt = document.createElement('option');
        opt.value = jahr;
        opt.textContent = jahr === 2007 ? '2007+' : jahr;
        jahrgangSelect.appendChild(opt);
      });

      var alleTeams = Array.from(new Set(data.gruppen.map(resolveTeamKey)));
      // Kategorien mit einem eigenen (verein "loewen") Team stehen alphabetisch
      // ganz oben im Filter. U13m/U14m/U15m bekommen dafuer ueber resolveTeamKey()
      // einen eigenen "-mdl"-Schluessel, getrennt vom geteilten Partnerverein-Team.
      var unsereTeamKeys = new Set(
        data.gruppen.filter(function (g) { return g.verein === 'loewen'; }).map(resolveTeamKey)
      );
      // Erwachsenenteams (aelter als U19) haben keine U-Nummer und stehen in einer
      // festen Reihenfolge ganz am Ende, statt ueber die U-Jahrgaenge sortiert zu werden.
      alleTeams.sort(function (a, b) {
        var eigenA = unsereTeamKeys.has(a);
        var eigenB = unsereTeamKeys.has(b);
        if (eigenA !== eigenB) return eigenA ? -1 : 1;
        if (eigenA && eigenB) return a.localeCompare(b);
        var ia = ERWACHSENEN_TEAM_REIHENFOLGE.indexOf(a);
        var ib = ERWACHSENEN_TEAM_REIHENFOLGE.indexOf(b);
        if (ia !== -1 || ib !== -1) {
          if (ia === -1) return -1;
          if (ib === -1) return 1;
          return ia - ib;
        }
        var na = parseInt(a.match(/\d+/)[0], 10);
        var nb = parseInt(b.match(/\d+/)[0], 10);
        return na - nb || a.localeCompare(b);
      });
      var teamSelect = document.getElementById('team-filter');
      alleTeams.forEach(function (team) {
        var opt = document.createElement('option');
        opt.value = team;
        opt.textContent = FILTER_LABELS[team] || team;
        teamSelect.appendChild(opt);
      });

      var chips = document.querySelectorAll('.filter-chip');
      var currentVerein = 'alle';
      var currentJahr = 'alle';
      var currentTeam = 'alle';

      /* Team-Modus zeigt eine Box je Team (cardHTML), Wochentag/Halle
         gruppieren stattdessen die einzelnen Termine neu (groupedHTML) —
         ein Moduswechsel baut das Grid deshalb komplett neu, ein reines
         Verschieben bestehender Boxen reicht hier nicht mehr aus. */
      function render(modus) {
        grid.innerHTML = (modus === 'wochentag' || modus === 'halle')
          ? groupedHTML(sessions, modus)
          : gruppenTeamReihenfolge.map(cardHTML).join('');
        if (window.lucide) window.lucide.createIcons();
        applyFilters();
      }

      function applyFilters() {
        var rows = grid.querySelectorAll('[data-verein]');
        var vereinListe = currentVerein.split(',');
        rows.forEach(function (row) {
          var vereinOk = currentVerein === 'alle' || vereinListe.indexOf(row.getAttribute('data-verein')) !== -1;
          var jahre = row.getAttribute('data-jahre').split(',');
          var jahrOk = currentJahr === 'alle' || jahre.indexOf(currentJahr) !== -1;
          var teamOk = currentTeam === 'alle' || row.getAttribute('data-team') === currentTeam;
          row.hidden = !(vereinOk && jahrOk && teamOk);
        });
        // Wochentag-/Halle-Box ausblenden, wenn alle ihre Zeilen weggefiltert sind.
        grid.querySelectorAll('.training-group').forEach(function (group) {
          var zeilen = group.querySelectorAll('.training-session-row');
          group.hidden = Array.prototype.every.call(zeilen, function (z) { return z.hidden; });
        });
      }

      // Deep-Link von den Team-Kacheln auf saison/nachwuchs.html, z.B.
      // trainingszeiten.html?team=U14m springt direkt zur passenden Team-Auswahl.
      var teamParam = new URLSearchParams(window.location.search).get('team');
      if (teamParam && alleTeams.indexOf(teamParam) !== -1) {
        currentTeam = teamParam;
        teamSelect.value = teamParam;
      }

      var sortSelect = document.getElementById('sort-select');
      sortSelect.addEventListener('change', function () { render(sortSelect.value); });
      render(sortSelect.value);

      if (teamParam && currentTeam === teamParam) {
        document.getElementById('zeiten').scrollIntoView({ block: 'start' });
      }

      chips.forEach(function (chip) {
        chip.addEventListener('click', function () {
          chips.forEach(function (c) { c.classList.remove('is-active'); c.setAttribute('aria-pressed', 'false'); });
          chip.classList.add('is-active');
          chip.setAttribute('aria-pressed', 'true');
          currentVerein = chip.getAttribute('data-filter');
          // "Alle" setzt auch Jahrgang- und Team-Filter zurück, damit wirklich
          // alle Zeilen wieder sichtbar werden statt nur den Verein zu lösen.
          if (currentVerein === 'alle') {
            currentJahr = 'alle';
            currentTeam = 'alle';
            jahrgangSelect.value = 'alle';
            teamSelect.value = 'alle';
          }
          applyFilters();
        });
      });

      jahrgangSelect.addEventListener('change', function () {
        currentJahr = jahrgangSelect.value;
        applyFilters();
      });

      teamSelect.addEventListener('change', function () {
        currentTeam = teamSelect.value;
        applyFilters();
      });
    });
});
