/* Einheitentests für Lernalgorithmus und Fragenlogik.  Aufruf: node --test tests/ */
import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };

const { schedule, strength, preview, isDue, isNew, isLeech, nachDuellFehler, fresh,
        AGAIN, HARD, GOOD, EASY } = await import('../assets/js/srs.js');
const { todayNum } = await import('../assets/js/store.js');
const { options, similarity, bewerte, normalize, shuffle, OHNE_ZUSATZ, OHNE_VORWORT, OHNE_FORMELKOPF } = await import('../assets/js/quiz.js');
const { CARDS, BY_ID } = await import('../data/index.js');
const { execFileSync } = await import('node:child_process');
const { writeFileSync, mkdtempSync, readFileSync } = await import('node:fs');
const { join } = await import('node:path');
const { tmpdir } = await import('node:os');

/* Der Scheduler laesst ein Intervall nur dann voll wachsen, wenn die Karte auch
   faellig war. Ketten von schedule()-Aufrufen am selben Tag beschreiben sonst
   einen Fall, den es in der App nicht gibt. Dieser Helfer laesst den Termin
   eintreten, ohne die Uhr zu stellen. */
const faellig = (cs) => ({ ...cs, due: todayNum() });

/* ---------------- Scheduler ---------------- */

test('frische Karte ist neu und heute fällig', () => {
  const f = fresh();
  assert.equal(f.reps, 0);
  assert.equal(f.seen, 0);
  assert.ok(isNew(f));
  assert.ok(isDue(f));
});

test('erste richtige Antwort ergibt ein Intervall von einem Tag', () => {
  const s = schedule(fresh(), GOOD);
  assert.equal(s.iv, 1);
  assert.equal(s.reps, 1);
  assert.equal(s.due, todayNum() + 1);
  assert.equal(s.ok, 1);
});

test('„leicht" beim ersten Mal ergibt drei Tage', () => {
  assert.equal(schedule(fresh(), EASY).iv, 3);
});

test('„nochmal" setzt zurück, zählt einen Lapse und senkt den Leichtigkeitsfaktor', () => {
  let s = schedule(fresh(), GOOD);
  s = schedule(s, GOOD);
  const before = s.ef;
  const after = schedule(s, AGAIN);
  assert.equal(after.reps, 0);
  assert.equal(after.iv, 0);
  assert.equal(after.lapses, 1);
  assert.ok(after.ef < before, 'EF muss sinken');
  assert.equal(after.due, todayNum(), 'nach einem Fehler wieder heute fällig');
  assert.equal(after.ok, s.ok, 'ein Fehler zählt nicht als Treffer');
});

test('Nachlernen in derselben Einheit zaehlt nicht als zweiter Aussetzer', () => {
  let s = schedule(fresh(), GOOD);
  s = schedule(s, GOOD);
  const erster = schedule(s, AGAIN);                       // Karte kippt um
  const zweiter = schedule(erster, AGAIN, { nachlernen: true });   // gleich nochmal falsch
  const dritter = schedule(zweiter, AGAIN, { nachlernen: true });
  assert.equal(erster.lapses, 1);
  assert.equal(dritter.lapses, 1, 'drei Fehlversuche in einer Einheit sind ein Aussetzer');
  assert.equal(dritter.ef, erster.ef, 'der Leichtigkeitsfaktor faellt nur einmal');
  assert.equal(dritter.seen, erster.seen + 2, 'gesehen wurde die Karte trotzdem dreimal');
  assert.equal(dritter.due, todayNum());
  // Am naechsten Termin kippt sie erneut - das ist ein neuer Aussetzer.
  const spaeter = schedule(dritter, AGAIN);
  assert.equal(spaeter.lapses, 2);
  assert.ok(spaeter.ef < dritter.ef);
});

test('Intervalle wachsen bei wiederholtem „gut" bis zum Deckel', () => {
  let s = fresh();
  let prev = 0;
  for (let i = 0; i < 12; i++) {
    s = schedule(faellig(s), GOOD);
    if (prev >= 365) { assert.equal(s.iv, 365, 'am Deckel bleibt das Intervall stehen'); break; }
    assert.ok(s.iv > prev, `Intervall ${s.iv} muss größer als ${prev} sein`);
    prev = s.iv;
  }
});

test('auch „schwer" verlängert das Intervall immer, nie gleich oder kürzer', () => {
  for (const start of [1, 2, 3, 4, 7, 15, 40, 120]) {
    const base = { ...fresh(), reps: 3, iv: start, due: todayNum() };   // Termin ist da
    for (let run = 0; run < 60; run++) {
      const s = schedule({ ...base }, HARD);
      assert.ok(s.iv > start, `iv ${start} → ${s.iv}: „schwer" darf nicht stagnieren`);
    }
  }
});

test('Intervallvorschau ist stabil – derselbe Knopf zeigt nicht mal dies, mal das', () => {
  const states = [fresh(), schedule(fresh(), GOOD), schedule(schedule(fresh(), GOOD), GOOD)];
  for (const cs of states) {
    for (const g of [HARD, GOOD, EASY]) {
      const seen = new Set(Array.from({ length: 60 }, () => preview(cs, g)));
      assert.equal(seen.size, 1, `Vorschau schwankt zwischen: ${[...seen].join(', ')}`);
    }
  }
});

test('Intervall bleibt in den Grenzen 1 bis 365', () => {
  let s = fresh();
  for (let i = 0; i < 60; i++) {
    for (const g of [GOOD, EASY, HARD]) {
      s = schedule(s, g);
      assert.ok(s.iv >= 1 && s.iv <= 365, `Intervall außerhalb der Grenzen: ${s.iv}`);
      assert.ok(Number.isInteger(s.iv), 'Intervall muss ganzzahlig sein');
      assert.ok(s.due >= todayNum(), 'Fälligkeit darf nicht in der Vergangenheit liegen');
    }
  }
});

test('Leichtigkeitsfaktor bleibt zwischen 1,3 und 2,9', () => {
  let s = fresh();
  for (let i = 0; i < 40; i++) s = schedule(s, HARD);
  assert.ok(s.ef >= 1.3, `EF zu klein: ${s.ef}`);
  let t = fresh();
  for (let i = 0; i < 40; i++) t = schedule(t, EASY);
  assert.ok(t.ef <= 2.9, `EF zu groß: ${t.ef}`);
});

test('„leicht" bringt ein längeres Intervall als „gut", „gut" ein längeres als „schwer"', () => {
  const base = faellig(schedule(faellig(schedule(faellig(schedule(fresh(), GOOD)), GOOD)), GOOD));
  const ivs = [HARD, GOOD, EASY].map(g => {
    // Streuung ausmitteln, damit der Vergleich nicht am Zufall hängt
    const runs = Array.from({ length: 200 }, () => schedule({ ...base }, g).iv);
    return runs.reduce((a, b) => a + b, 0) / runs.length;
  });
  assert.ok(ivs[0] < ivs[1], `schwer (${ivs[0]}) muss unter gut (${ivs[1]}) liegen`);
  assert.ok(ivs[1] < ivs[2], `gut (${ivs[1]}) muss unter leicht (${ivs[2]}) liegen`);
});

test('Reifegrad liegt immer zwischen 0 und 1', () => {
  assert.equal(strength(null), 0);
  assert.equal(strength(fresh()), 0);
  let s = fresh();
  for (let i = 0; i < 20; i++) {
    s = schedule(s, i % 5 === 0 ? AGAIN : GOOD);
    const v = strength(s);
    assert.ok(v >= 0 && v <= 1, `Reifegrad außerhalb 0..1: ${v}`);
  }
});

test('Wackelkandidat wird erst nach mehreren Fehlern erkannt', () => {
  let s = fresh();
  assert.equal(isLeech(s), false);
  for (let i = 0; i < 5; i++) s = schedule(schedule(s, GOOD), AGAIN);
  assert.equal(isLeech(s), true);
});

test('Intervallvorschau ist für jede Bewertung eine nichtleere Angabe', () => {
  for (const cs of [null, fresh(), schedule(schedule(fresh(), GOOD), GOOD)]) {
    for (const g of [AGAIN, HARD, GOOD, EASY]) {
      const p = preview(cs, g);
      assert.equal(typeof p, 'string');
      assert.ok(p.length > 0);
    }
  }
  assert.equal(preview(fresh(), AGAIN), 'gleich');
});

test('Scheduler verändert den übergebenen Zustand nicht', () => {
  const s = schedule(fresh(), GOOD);
  const copy = JSON.parse(JSON.stringify(s));
  schedule(s, EASY);
  assert.deepEqual(s, copy, 'schedule() muss frei von Nebenwirkungen sein');
});

/* ---------------- Antwortoptionen ---------------- */

test('jede Karte liefert vier verschiedene Optionen mit der richtigen darunter', () => {
  for (const c of CARDS) {
    for (let run = 0; run < 4; run++) {
      const o = options(c);
      assert.equal(o.length, 4, `${c.id}: ${o.length} Optionen`);
      assert.equal(new Set(o).size, 4, `${c.id}: doppelte Optionen (${o.join(' | ')})`);
      assert.ok(o.includes(c.a), `${c.id}: richtige Antwort fehlt`);
    }
  }
});

test('Kartendaten sind vollständig und eindeutig', () => {
  const ids = new Set(), qs = new Set();
  for (const c of CARDS) {
    assert.ok(c.q && c.q.length >= 8, `${c.id}: Frage zu kurz`);
    assert.ok(c.a && c.a.length > 0, `${c.id}: keine Antwort`);
    assert.ok([1, 2, 3].includes(c.d), `${c.id}: ungültige Stufe`);
    assert.ok(!ids.has(c.id), `doppelte ID ${c.id}`);
    assert.ok(!qs.has(c.q), `doppelte Frage: ${c.q}`);
    ids.add(c.id); qs.add(c.q);
    assert.equal(BY_ID[c.id], c);
    if (c.w) assert.ok(!c.w.includes(c.a), `${c.id}: Ablenker enthält die richtige Antwort`);
  }
});

test('Zahlwörter und Ziffern gelten als dieselbe Antwort', () => {
  // 93 Karten haben ein Zahlwort in der Lösung. Wer „8" tippt, hat die Frage
  // nach den Planeten richtig beantwortet – das darf nicht als Fehler zählen.
  for (const [ein, loesung] of [['8', 'Acht'], ['sieben', '7'], ['12', 'Zwölf'], ['2 Minuten', 'Zwei Minuten']]) {
    assert.ok(similarity(ein, loesung) >= 0.95, `„${ein}" gilt nicht als „${loesung}"`);
  }
  // Zusammensetzungen bleiben unangetastet: Ersetzt werden nur ganze Woerter.
  // „Vierzig" stand hier frueher als Beispiel fuer ein unberuehrtes Wort; seit
  // die Zehner als Zahlwoerter gelten, ist es selbst eins – der Punkt der Pruefung
  // bleibt, dass kein „4zig" daraus wird.
  assert.equal(normalize('Vierzig'), '40');
  assert.equal(normalize('Vierzigjährig'), 'vierzigjaehrig');
  assert.equal(normalize('Siebenschläfer'), 'siebenschlaefer');
  assert.equal(normalize('zweite Ableitung'), 'zweite ableitung');
  for (const [ein, loesung] of [['fünfzig', 'Nach 50 Jahren'], ['20', 'Zwanzig Tage']]) {
    assert.ok(similarity(ein, loesung) >= 0.95, `„${ein}" gilt nicht als „${loesung}"`);
  }
});

test('zugelassene Nebenschreibweisen zählen als richtig, Ablenker nicht', () => {
  const mitAz = CARDS.filter(c => c.az && c.az.length);
  assert.ok(mitAz.length > 0, 'keine Karte mit Nebenschreibweise');
  for (const c of mitAz) {
    for (const z of c.az) {
      const beste = Math.max(...[c.a, ...c.az].map(l => similarity(z, l)));
      assert.ok(beste >= 0.9, `${c.id}: „${z}" wird nicht anerkannt`);
    }
    for (const w of c.w || []) {
      const beste = Math.max(...[c.a, ...c.az].map(l => similarity(w, l)));
      assert.ok(beste < 0.8, `${c.id}: Ablenker „${w}" gilt als richtig`);
    }
  }
});

test('Karten-IDs hängen nur an der Frage, nicht an der Position', async () => {
  /* Frueher: ein zweites import('../data/index.js') und deepEqual gegen das
     erste. ES-Module werden zwischengespeichert – der zweite Import liefert
     DASSELBE Objekt, der Test verglich das Kartenfeld also mit sich selbst und
     haette auch bestanden, wenn die Kennung aus der Zeilennummer entstuende.
     Jetzt wird die Kennung aus dem Fragetext nachgerechnet, unabhaengig von
     data/index.js, und die Reihenfolge dabei ausdruecklich veraendert. */
  const { kennung } = await import('../scripts/karte-aendern.mjs');
  const gemischt = [...CARDS].reverse();
  for (const c of gemischt.slice(0, 200)) {
    assert.equal(c.id, kennung(c.q, c.cat),
      `${c.id}: die Kennung stimmt nicht mit dem Fragetext ueberein`);
  }
  assert.equal(new Set(CARDS.map(c => c.id)).size, CARDS.length, 'doppelte Kennungen');
});

/* ---------------- Freie Eingabe ---------------- */

test('normalize vereinheitlicht Umlaute, Satzzeichen und Füllwörter', () => {
  assert.equal(normalize('Öl'), 'oel');
  assert.equal(normalize('Die Zugspitze!'), 'zugspitze');
  assert.equal(normalize('  MEHRERE   Leerzeichen '), 'mehrere leerzeichen');
  assert.equal(normalize('Straße'), 'strasse');
});

test('Zeichen ohne Taste werden zu Woertern, nicht zu nichts', () => {
  /* Vorher fielen sie ersatzlos weg. Beim Nachschlagen hiess das: Wer ∫ eintippt,
     bekommt nicht die Integralkarten, sondern zwanzig zufaellige - die Suche
     hielt das Feld fuer leer. Alle diese Zeichen stehen auf echten Karten. */
  assert.equal(normalize('∫'), 'integral');
  assert.equal(normalize('∑'), 'summe');
  assert.equal(normalize('≠'), 'ungleich');
  assert.equal(normalize('≈'), 'ungefaehr');
  assert.equal(normalize('∞'), 'unendlich');
  assert.equal(normalize('a ≤ b'), 'a kleiner gleich b');
  assert.equal(normalize('Σ'), 'sigma', 'das griechische Sigma bleibt Sigma');
  // Eine Eingabe, von der nichts uebrig bleibt, ist und bleibt leer.
  assert.equal(normalize('???'), '');
});

/* Ein deutsches Tastenfeld gibt í, ó, ø, ř oder ć gar nicht her - wer „Brasilia"
   tippt, hat die Hauptstadt gewusst. Bekannt waren nur é, à, ç und ñ; alles
   andere fiel dem Muster [^a-z0-9] zum Opfer und zerriss das Wort: Aus
   „Brasília" wurde „bras lia". Umlaute bleiben ausdruecklich in der deutschen
   Umschrift - die kann man tippen, und „Konigs" statt „Königs" ist ein
   Schreibfehler, kein Tastaturproblem. */
test('fremde Diakritika fallen auf ihren Grundbuchstaben', () => {
  assert.equal(normalize('Brasília'), 'brasilia');
  assert.equal(normalize('Jørn Utzon'), 'jorn utzon');
  assert.equal(normalize('Bedřich Smetana'), 'bedrich smetana');
  assert.equal(normalize('Solidarność'), 'solidarnosc');
  assert.equal(normalize('Niccolò Machiavelli'), 'niccolo machiavelli');
  assert.equal(normalize('Gabriel García Márquez'), 'gabriel garcia marquez');
  // Die deutsche Umschrift bleibt, sonst hiesse „Öl" auf einmal „ol".
  assert.equal(normalize('Öl'), 'oel');
  assert.equal(normalize('Köln'), 'koeln');
  // Zerlegt eingegebene Umlaute (a + Trema) muessen genauso ankommen.
  assert.equal(normalize('O\u0308l'), 'oel');
});

/* Der Gegenbeweis am ganzen Bestand: Keine Karte darf die Tastenfeld-Schreibweise
   ihrer eigenen Antwort abweisen. */
test('jede Antwort ist auch ohne fremde Diakritika richtig', () => {
  const HALTEN = new Set(['ä', 'ö', 'ü', 'Ä', 'Ö', 'Ü', 'ß']);
  const tastenfeld = (t) => [...t].map(z => HALTEN.has(z) ? z
    : z.normalize('NFD').replace(/[\u0300-\u036f]/g, '')
       .replace(/ø/g, 'o').replace(/Ø/g, 'O').replace(/æ/g, 'ae').replace(/œ/g, 'oe')
       .replace(/ł/g, 'l').replace(/Ł/g, 'L').replace(/đ/g, 'd').replace(/þ/g, 'th')).join('');
  const schlecht = [];
  // c.az sind die zugelassenen Nebenschreibweisen. Hier stand einmal c.al -
  // ein Feld, das es nirgends gibt: Der „Rundumbeweis" prueft dann nur die
  // Hauptantworten und laesst genau die Haelfte aus, fuer die er gedacht war.
  for (const c of CARDS) for (const t of [c.a, ...(c.az || [])]) {
    const getippt = tastenfeld(t);
    if (getippt === t) continue;
    const note = bewerte(c, getippt);
    if (note < 0.8) schlecht.push(`${c.id}: „${getippt}" gilt nur zu ${note.toFixed(2)} als „${t}"`);
  }
  assert.deepEqual(schlecht, [], 'Antworten, die ohne Sonderzeichen durchfallen');
});

/* Die Zahlwortliste war ein Objektliteral - da antwortet auch die
   Prototypenkette. Wer „constructor" tippte, bekam „function Object() { [native
   code] }" in die Bewertung. */
test('Wörter aus der Prototypenkette bleiben Wörter', () => {
  for (const w of ['constructor', 'toString', 'valueOf', 'hasOwnProperty', '__proto__']) {
    assert.equal(normalize(w), w.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim(),
      `„${w}" wurde zu „${normalize(w)}"`);
  }
  assert.equal(normalize('sieben'), '7', 'die Zahlwörter müssen weiter greifen');
});

test('normalize schneidet keine Wortteile aus zusammengesetzten Wörtern', () => {
  // „in", „im", „von" usw. dürfen nur als eigenständige Wörter entfallen
  assert.equal(normalize('Induktion'), 'induktion');
  assert.equal(normalize('Immunsystem'), 'immunsystem');
  assert.equal(normalize('Vondersee'), 'vondersee');
  assert.equal(normalize('Dampfmaschine'), 'dampfmaschine');
});

test('similarity erkennt Treffer, Beinahetreffer und Fehlgriffe', () => {
  assert.equal(similarity('Zugspitze', 'Zugspitze'), 1);
  assert.ok(similarity('zugspitze', 'Die Zugspitze') > 0.85, 'Artikel darf nicht stören');
  assert.ok(similarity('Zugspize', 'Zugspitze') > 0.8, 'ein Tippfehler darf nicht durchfallen');
  assert.ok(similarity('Brocken', 'Zugspitze') < 0.5, 'falsche Antwort muss klar durchfallen');
  assert.equal(similarity('', 'Zugspitze'), 0);
});


/* Der Dreher – zwei vertauschte Nachbarzeichen – ist auf der Handytastatur der
   haeufigste Vertipper, und er ist ein Tippfehler und kein Wissensfehler.
   Gemessen wurden vorher 8,6 % aller Dreher als „passt" gewertet, jetzt 77,7 %. */
test('ein Buchstabendreher ist ein Tippfehler, kein anderes Wort', () => {
  assert.ok(similarity('Varusshclacht', 'Varusschlacht') >= 0.8,
    'Dreher auf der Kopfgrenze eines langen Wortes');
  assert.ok(similarity('Impressionsimus', 'Impressionismus') >= 0.8, 'Dreher im hinteren Teil');
  assert.ok(similarity('Alexandre der Große', 'Alexander der Große') >= 0.8, 'Dreher in einem von drei Woertern');
  // Ein Dreher kostet weniger als eine echte Verwechslung derselben Laenge
  assert.ok(similarity('Bren', 'Bern') > similarity('Bonn', 'Bern'),
    '„Bren" weiss die Antwort, „Bonn" nicht');
});

/* Die Ausnahme fuer den Dreher darf die Kopfregel nicht aufweichen: Im Deutschen
   sitzt die Unterscheidung vorn, und diese Paare ERSETZEN Zeichen, sie tauschen
   sie nicht. Sie muessen weiterhin klar unter „passt" bleiben. */
test('vorn unterschiedene Woerter bleiben getrennt', () => {
  for (const [a, b] of [
    ['Impressionismus', 'Expressionismus'],
    ['intramuskulaer', 'intermuskulaer'],
    ['Bundesrat', 'Bundestag'],
    ['Zinn', 'Zink'], ['Au', 'Ag'], ['XIV', 'XVI'], ['Kiel', 'Kohl'],
  ]) {
    assert.ok(similarity(a, b) < 0.8, `„${a}" darf nicht als „${b}" gelten (${similarity(a, b)})`);
  }
});

/* Die Kopfregel verzeiht einen Vertipper nur in der HINTEREN Worthaelfte – und
   der Gegentest weiter unten mass ausgerechnet diese Haelfte: Er setzt den
   Fehler bei 75 Prozent der Wortlaenge. Fuer die vordere Haelfte war die
   Sammlung ungeprueft. Gemessen ueber alle frei abfragbaren Karten und die vier
   Vertipperarten der Handytastatur kamen 39,9 Prozent auf „passt"; der Rest
   landete fast vollstaendig bei „knapp daneben" – auch ein einzelner
   ausgelassener Buchstabe in einem von sechs Woertern. */
test('ein Vertipper vorn im Wort faellt nicht mehr durch, wenn der Rest stimmt', () => {
  for (const [e, l] of [
    ['Die Zgspitze in Bayern', 'Die Zugspitze in Bayern'],            // ausgelassen, zweites Zeichen
    ['Der Ptersdom in Rom', 'Der Petersdom in Rom'],
    ['Die Nordsse und die Ostsee', 'Die Nordsee und die Ostsee'],
    ['Wien ist die Haupstadt von Oesterreich', 'Wien ist die Hauptstadt von Oesterreich'],
    ['Die Kette aus Nucleotiden', 'Die Kette aus Nukleotiden'],       // Nachbartaste vorn
  ]) {
    assert.ok(similarity(e, l) >= 0.8, `„${e}" gegen „${l}" (${similarity(e, l).toFixed(2)})`);
  }
});

/* Drei Bedingungen halten die Ausnahme eng. Jede ist einzeln gegengeprobt:
   Nimmt man sie heraus, gilt die Zeile daneben als richtige Antwort. */
test('die Ausnahme fuer den Vertipper bleibt eng', () => {
  const zuWeit = [
    // ohne Anker – eine Einwortantwort hat nichts, was den Rest festhaelt
    ['Zgspitze', 'Zugspitze'],
    // mehr als ein Buchstabe – das ist kein Vertipper mehr
    ['Die Zgsptze in Bayern', 'Die Zugspitze in Bayern'],
    // zu kurz – „Zinn" und „Zink" meinen etwas anderes, nicht dasselbe
    ['Zinn und Kupfer', 'Zink und Kupfer'],
    // ein Wort, das die Sammlung selbst als Antwort behauptet
    ['Die erste Anleitung ist null', 'Die erste Ableitung ist null'],
    ['Ein metallischer Wirkstoff aus mehreren Elementen', 'Ein metallischer Werkstoff aus mehreren Elementen'],
  ];
  for (const [e, l] of zuWeit) {
    assert.ok(similarity(e, l) < 0.8, `„${e}" darf nicht als „${l}" gelten (${similarity(e, l).toFixed(2)})`);
  }
});

test('similarity liefert nie Werte außerhalb von 0 bis 1', () => {
  const probe = ['', 'a', 'xyz', '1234', 'Ein sehr langer Satz mit vielen Wörtern darin'];
  for (const c of CARDS.slice(0, 200)) {
    for (const p of probe) {
      const v = similarity(p, c.a);
      assert.ok(v >= 0 && v <= 1, `similarity(${JSON.stringify(p)}, ${JSON.stringify(c.a)}) = ${v}`);
    }
  }
});

test('shuffle behält alle Elemente und verändert das Original nicht', () => {
  const src = Array.from({ length: 50 }, (_, i) => i);
  const out = shuffle(src);
  assert.equal(out.length, src.length);
  assert.deepEqual([...out].sort((a, b) => a - b), src);
  assert.deepEqual(src, Array.from({ length: 50 }, (_, i) => i));
});

test('normalize übersetzt Hoch-, Tiefstellungen und griechische Zeichen', () => {
  assert.equal(normalize('H₂O'), normalize('H2O'));
  assert.equal(normalize('a² + b² = c²'), normalize('a2 + b2 = c2'));
  assert.equal(normalize('E = mc²'), normalize('E = mc2'));
  assert.equal(normalize('π'), 'pi');
  assert.equal(normalize('90°'), '90 grad');
});

test('normalize liefert für sinnhafte Eingaben nie einen leeren Text', () => {
  for (const s of ['π', '²', '±', '√2', '10 °C', 'µ']) {
    assert.notEqual(normalize(s), '', `„${s}" normalisiert zu einem leeren Text`);
  }
});

test('Formeleingaben in Alltagsschreibweise werden als richtig erkannt', () => {
  const paare = [['H2O', 'H₂O'], ['a2+b2=c2', 'a² + b² = c²'], ['E=mc2', 'E = mc²'], ['pi', 'π']];
  for (const [eingabe, loesung] of paare) {
    assert.ok(similarity(eingabe, loesung) >= 0.8,
      `„${eingabe}" gegen „${loesung}" ergab nur ${similarity(eingabe, loesung).toFixed(2)}`);
  }
});

test('Verneinungen und Zusätze werden nicht als richtig durchgewinkt', () => {
  const faelle = [
    ['Nicht die Zugspitze', 'Die Zugspitze'],
    ['Bayern ist es nicht, sondern Hessen', 'Bayern'],
    ['Der Satz des Pythagoras ist hier völlig falsch und gilt gar nicht', 'Satz des Pythagoras'],
    ['keine Ahnung, vielleicht Berlin', 'Berlin'],
  ];
  for (const [eingabe, loesung] of faelle) {
    const v = similarity(eingabe, loesung);
    assert.ok(v < 0.8, `„${eingabe}" gegen „${loesung}" wurde mit ${v.toFixed(2)} akzeptiert`);
  }
});

test('knappe richtige Eingaben gelten weiterhin', () => {
  const paare = [
    ['Pythagoras', 'Satz des Pythagoras'],
    ['Zugspitze', 'Die Zugspitze'],
    ['Bayern', 'Bayern'],
    ['die zugspitze', 'Zugspitze'],
    ['Karl der Grosse', 'Karl der Große'],
  ];
  for (const [eingabe, loesung] of paare) {
    const v = similarity(eingabe, loesung);
    assert.ok(v >= 0.8, `„${eingabe}" gegen „${loesung}" ergab nur ${v.toFixed(2)}`);
  }
});

test('keine Antwort im Bestand normalisiert zu einem leeren Text', () => {
  const leer = CARDS.filter(c => normalize(c.a) === '');
  assert.deepEqual(leer.map(c => c.a), [],
    'diese Antworten könnten bei freier Eingabe nie als richtig erkannt werden');
});

test('jede Antwort im Bestand stimmt mit sich selbst überein', () => {
  const schlecht = CARDS.filter(c => similarity(c.a, c.a) < 1);
  assert.deepEqual(schlecht.map(c => c.a), []);
});

test('eine Antwort wird auch mit anderer Groß- und Kleinschreibung erkannt', () => {
  for (const c of CARDS.slice(0, 300)) {
    assert.ok(similarity(c.a.toUpperCase(), c.a) >= 0.95, `${c.id}: ${c.a}`);
  }
});

test('eine richtige Antwort verkürzt das Intervall nie', () => {
  // „leicht" ergibt 3 Tage; ein anschließendes „schwer" darf nicht auf 2 zurückfallen
  for (const erst of [HARD, GOOD, EASY]) {
    const nach1 = faellig(schedule(fresh(), erst));
    for (const zweit of [HARD, GOOD, EASY]) {
      for (let run = 0; run < 30; run++) {
        const nach2 = schedule({ ...nach1 }, zweit);
        assert.ok(nach2.iv > nach1.iv,
          `${nach1.iv} Tage → ${nach2.iv} Tage bei Bewertung ${zweit}: Rückschritt trotz richtiger Antwort`);
      }
    }
  }
});

test('die Bewertungsknöpfe versprechen unterschiedliche Intervalle', () => {
  for (const erst of [HARD, GOOD, EASY]) {
    const cs = faellig(schedule(fresh(), erst));
    const gezeigt = [HARD, GOOD, EASY].map(g => preview(cs, g));
    assert.equal(new Set(gezeigt).size, 3,
      `nach „${erst}" zeigen die Knöpfe ${gezeigt.join(' / ')}`);
  }
});

test('eine falsche Zahl macht die Antwort falsch', () => {
  const faelle = [
    ['5 Liter', '1,5 Liter'],
    ['3 Stunden', '7 Stunden'],
    ['12 Bundesländer', '16 Bundesländer'],
    ['3,20 Meter', '2,44 Meter'],
  ];
  for (const [eingabe, loesung] of faelle) {
    const v = similarity(eingabe, loesung);
    assert.ok(v < 0.8, `„${eingabe}" gegen „${loesung}" wurde mit ${v.toFixed(2)} akzeptiert`);
  }
});

test('eine unvollständige Antwort gilt nicht als richtig', () => {
  const faelle = [
    ['Länge mal Breite', 'Länge mal Breite mal Höhe'],
    ['Grundseite mal Höhe', 'Grundseite mal Höhe geteilt durch 2'],
    ['Kapital mal Zinssatz', 'Kapital mal Zinssatz geteilt durch 100'],
  ];
  for (const [eingabe, loesung] of faelle) {
    const v = similarity(eingabe, loesung);
    assert.ok(v < 0.8, `„${eingabe}" gegen „${loesung}" wurde mit ${v.toFixed(2)} akzeptiert`);
  }
});

test('eine falsche Formel gilt nicht als richtige Antwort', () => {
  const faelle = [
    ['a² − b² = c²', 'a² + b² = c²'],
    ['(a + b)² = a² − 2ab + b²', '(a + b)² = a² + 2ab + b²'],
    ['−cos(x)', 'cos(x)'],
    ['sin(x)', 'cos(x)'],
    ['A = 2 · π · r', 'A = π · r²'],
    ['U = R + I', 'U = R · I'],
  ];
  for (const [eingabe, loesung] of faelle) {
    const v = similarity(eingabe, loesung);
    assert.ok(v < 0.8, `„${eingabe}" gegen „${loesung}" wurde mit ${v.toFixed(2)} akzeptiert`);
  }
});

test('Formeln gelten unabhängig von der Schreibweise der Zeichen', () => {
  const faelle = [
    ['a2+b2=c2', 'a² + b² = c²'],
    ['E=mc2', 'E = mc²'],
    ['-273,15 °C', '−273,15 °C'],
    ['U = R * I', 'U = R · I'],
  ];
  for (const [eingabe, loesung] of faelle) {
    const v = similarity(eingabe, loesung);
    assert.ok(v >= 0.8, `„${eingabe}" gegen „${loesung}" ergab nur ${v.toFixed(2)}`);
  }
});

test('Bindestrichnamen bleiben unversehrt', () => {
  for (const name of ['Marie-Antoinette', 'Hitler-Stalin-Pakt', 'D-Day, 6. Juni 1944', 'Der Zwei-plus-Vier-Vertrag']) {
    assert.equal(similarity(name, name), 1, `„${name}" stimmt nicht mit sich selbst überein`);
  }
});

/* Der schlimmste denkbare Fehler dieser App: eine falsche Eingabe als richtig
   abnicken. Wer beim freien Abrufen den Ablenker tippt, bekommt sonst ein Häkchen
   auf eine Falschantwort und lernt sie als richtig. Eine frühere Fassung des
   Vergleichs tat das bei 148 Karten – „Ag" galt als Symbol für Gold. */
test('kein Ablenker im Bestand wird als richtige Eingabe durchgewunken', () => {
  const durchgerutscht = [];
  let geprueft = 0, gelb = 0;
  for (const c of CARDS) {
    if (!c.w || c.mc) continue;
    for (const w of c.w) {
      // bewerte() statt similarity(): So laeuft der Rundumschlag durch denselben
      // Weg wie die App, samt Nebenschreibweisen und Mengenkarten.
      const punkte = bewerte(c, w);
      geprueft++;
      if (punkte >= 0.8) durchgerutscht.push(`„${w}" galt als „${c.a}" (${c.id})`);
      else if (punkte >= 0.6) gelb++;
    }
  }
  /* Ohne diese Zeile bestuende der Test auch dann, wenn gar keine Karte mehr
     Ablenker haette - er prueft dann nichts und meldet trotzdem gruen. */
  assert.ok(geprueft > 6000, `nur ${geprueft} Ablenker geprueft – die Gegenprobe liefe fast ins Leere`);
  assert.deepEqual(durchgerutscht, [], durchgerutscht.join('\n'));
  /* Das gelbe Band mitdeckeln: „Nimmt er genug an?" allein bestuende auch eine
     Fassung, die alles durchwinkt. Gemessen bei Einfuehrung: 8,6 % der Ablenker
     landen bei „knapp daneben – vergleich genau". */
  assert.ok(gelb / geprueft <= 0.12,
    `${(100 * gelb / geprueft).toFixed(1)} % der Ablenker landen im gelben Band (gemessen waren 8,6 %)`);
});

/* Ein zweiter Blickwinkel auf dieselbe Frage: nicht der gebaute Ablenker,
   sondern die Antwort einer ANDEREN Karte desselben Teilgebiets. Die ist
   thematisch nah, sprachlich aehnlich gebaut und trotzdem falsch – und anders
   als die Ablenker hat sie niemand als Gegenstueck entworfen.

   VOLLSTAENDIG, nicht als Stichprobe. Vorher zog der Test je Karte ZWEI
   zufaellige Geschwister. In einem Teilgebiet mit sechzig Karten trifft er
   ein bestimmtes Paar damit in etwa drei Prozent der Faelle – und genau das
   ist passiert: Ein Schwung neuer Karten brachte neun Paare in den Bestand,
   die ihre eigene Frage ein zweites Mal stellten („Wie heisst die Gerade, der
   sich ein Graph beliebig naehert?" neben „In der Kurvendiskussion sucht man
   die Gerade …"). Der Test meldete drei davon, sechs liefen durch und standen
   monatelang im Bestand. Jetzt laufen alle Geschwisterpaare: rund 158.000
   statt 5.000, gemessen 28 Sekunden.

   Drei Ausnahmen, und zwar begruendete:
   - Dieselbe Antwort, anders geschrieben („Gotik" und „Die Gotik"). Zwei Fragen
     duerfen sich eine Antwort teilen; verglichen wird deshalb die normalisierte
     Fassung und nicht die Zeichenkette.
   - Dieselbe Zahl („Elf" Spieler und „11 m" Strafstoss). Wer auf die
     Entfernungsfrage „elf" tippt, hat sie gewusst – die Einheit steht in der
     Frage.
   - Eine Antwort, die die andere Wort fuer Wort enthaelt: „Der Amazonas" steckt
     in „Der Amazonas-Regenwald". Das ist keine fremde Antwort, sondern dieselbe
     genauer. */
test('die Antwort einer fremden Karte gilt nicht als richtig', () => {
  const nachGebiet = new Map();
  for (const c of CARDS) {
    const k = c.cat + '/' + c.sub;
    if (!nachGebiet.has(k)) nachGebiet.set(k, []);
    nachGebiet.get(k).push(c);
  }
  /* „Eines" ist ein Zahlwort und faellt in normalize() als Fuellwort weg -
     ohne diese Zeile zaehlte „1" gegen „Eines" als Durchrutscher. */
  const ZAHLWORT = { eins: '1', eines: '1', ein: '1', eine: '1', zwei: '2', drei: '3', vier: '4',
    fuenf: '5', sechs: '6', sieben: '7', acht: '8', neun: '9', zehn: '10', elf: '11', zwoelf: '12' };
  /* „Achtmal" und „Acht" nennen dieselbe Zahl, „Nach der fünften" und „Fünf"
     ebenso. Ohne diese Formen galt die Antwort der Nachbarkarte als fremd,
     obwohl sie nur anders gebeugt war (Messi achtmal, acht EM-Titel). */
  const ORDNUNG = { erst: '1', dritt: '3', siebt: '7', acht: '8' };
  const zahlwort = (w) => ZAHLWORT[w] || ZAHLWORT[w.replace(/mal$/, '')]
    || ZAHLWORT[w.replace(/te[nrs]?$/, '')] || ZAHLWORT[w.replace(/ste[nrs]?$/, '')]
    || ORDNUNG[w.replace(/e[nrs]?$/, '')];
  const zahlen = (t) => {
    const roh = String(t).toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue')
      .replace(/ß/g, 'ss').match(/[a-z0-9]+/g) || [];
    return roh.map(w => (/^\d+$/.test(w) ? w : zahlwort(w))).filter(Boolean);
  };
  const gleicheZahl = (a, b) => {
    const x = zahlen(a), y = zahlen(b);
    return x.length === 1 && y.length === 1 && x[0] === y[0];
  };
  const folge = (t) => normalize(t).split(' ').filter(Boolean).join(' ');
  const enthalten = (a, b) => {
    const x = folge(a), y = folge(b);
    if (!x || !y) return false;
    return x === y || x.startsWith(y + ' ') || y.startsWith(x + ' ')
      || x.includes(' ' + y + ' ') || y.includes(' ' + x + ' ');
  };
  /* Die eine Ausnahme, die uebrig bleibt und keine Regel hergibt: Dieselbe
     Aussage einmal in Worten und einmal als Formel. Wer auf „Was besagt die
     Kettenregel?" die Formel tippt, hat sie gewusst - der Bewerter liegt dort
     richtig, und beide Karten sind ihr Geld wert. Sie stehen namentlich hier,
     damit eine spaetere Aenderung an einer von beiden auffaellt. */
  const ERLAUBT = new Set(['mat-1ufyejp|mat-115b27n', 'mat-115b27n|mat-1ufyejp',
    // Facebook heisst seit 2021 Meta – derselbe Konzern hat Instagram gekauft
    'pol-m0ojtz|pol-1cum8me',
    // „Mainz" ist eine Stadt, kein Fluss – als Antwort auf den Fluss durch Frankfurt abwegig
    'geo-1wf9kzm|geo-yt9vlc',
    /* Die Bibliothek traegt den Namen der Stadt: Wer auf „Wie hiess die groesste
       Bibliothek der Antike?" nur „Alexandria" tippt, hat sie gewusst. Die
       Stadtkarte (Leuchtturm) fragt etwas anderes, ihre Antwort ist hier aber
       trotzdem richtig. Gefunden mit Pruefsatz 6. */
    'ges-kq5ee7|ges-3epl3n',
    /* Die Niagarafaelle liegen an der Grenze USA–Kanada; wer dort die Antwort
       der Grenzkarte tippt („Kanada zu den USA"), nennt dieselben zwei Staaten
       und hat recht. */
    'geo-1cet63k|geo-nhw0hm', 'geo-nhw0hm|geo-1cet63k',
    /* Zwei Richtungen derselben Sache, beide mit Pruefsatz 7 in Gebrauch: Wer
       nach den Sauerstofftraegern im Blut gefragt „Erythrozyten" tippt – die
       Antwort der Fachbegriffskarte –, hat recht. Ebenso ist „Prinzip der
       Gegenwirkung" die richtige Antwort auf die Weitsprungfrage, deren
       Loesung nur ein „Wegen des" davorsetzt. */
    'nat-yysntv|nat-i4smfh', 'spo-cfffd|spo-1ge2cqh',
    /* „Fenster" kommt aus dem Lateinischen; wer dort „Latein" tippt – die
       Antwort zweier Nachbarkarten –, hat recht. Die Nebenschreibweise
       „Latein" hat die Pruefung der Stichprobe ergaenzt. */
    'spr-c2yj8p|spr-1sq0dp', 'spr-c2yj8p|spr-1lmk35c',
    /* Bei Höchsttempo steht ein Weltklassesprinter 0,08 bis 0,1 s am Boden. Wer
       dort „unter 0,1 s" tippt – die Antwort der Fehlstartkarte –, hat recht. */
    'spo-24dfun|spo-16zjy87']);

  const durchgerutscht = [];
  let geprueft = 0;
  for (const c of CARDS) {
    if (c.mc) continue;
    for (const fremd of nachGebiet.get(c.cat + '/' + c.sub)) {
      if (fremd.id === c.id || enthalten(fremd.a, c.a) || gleicheZahl(fremd.a, c.a)) continue;
      geprueft++;
      if (bewerte(c, fremd.a) < 0.8) continue;
      if (ERLAUBT.has(`${c.id}|${fremd.id}`)) continue;
      durchgerutscht.push(`${c.id}: „${fremd.a}" galt als „${c.a}" – ${c.q}`);
    }
  }
  /* Der Boden haelt die Vollstaendigkeit fest: Faellt der Test je wieder auf
     eine Stichprobe zurueck, sagt er es. */
  assert.ok(geprueft > 100000, `nur ${geprueft} fremde Antworten geprueft – der Test ist keine Vollpruefung mehr`);
  assert.deepEqual(durchgerutscht, [], durchgerutscht.slice(0, 10).join('\n'));
});

/* Dasselbe über Teilgebietsgrenzen hinweg. Der Test oben vergleicht nur Karten
   eines Teilgebiets; „Laktose" (Ernährung) und „Laktase" wären ohne Zufall nie
   aufgefallen. Voll ueber alle Paare waere zu teuer, deshalb nur Karten, deren
   Antworten ein Wort mit denselben vier Anfangsbuchstaben teilen – dort sitzen
   die Vertipper-Verwechslungen, die der Bewerter verzeiht. Rund 38.000 Paare,
   gut zehn Sekunden. */
test('die Antwort einer Karte aus einem fremden Teilgebiet gilt nicht als richtig', () => {
  const kopf = (t) => new Set(normalize(t).split(' ').filter(w => w.length >= 4).map(w => w.slice(0, 4)));
  const index = new Map();
  for (const c of CARDS) for (const k of kopf(c.a)) {
    if (!index.has(k)) index.set(k, []);
    index.get(k).push(c);
  }
  /* Was heute durchgeht, ist inhaltlich richtig oder als Eingabe abwegig. Jedes
     Paar steht einzeln hier, damit ein neues sofort auffaellt. */
  const ERLAUBT = new Set([
    'ges-p6xhl6|ges-khhfuf', // „Versailles" meint den Vertrag von Versailles
    'mat-jn04sr|mat-jdq9vr', // „Der Logarithmus" ist das Werkzeug, das die Karte meint
    'pol-1g0ho6z|pol-19r0m4j', // „Mit 18" = „Ab 18"
    'spo-1oqafrh|geo-1s27ays', 'spo-1oqafrh|geo-ostf3y', 'spo-1oqafrh|geo-174vmfg', // Frankreich richtet die Spiele in den Alpen aus
    'spr-1kfchxd|geo-fojbps', // „Austin" für Austen ist ein Vertipper des Namens, kein anderer Begriff
    'mat-10xfssj|mat-195rkl', 'mat-195rkl|mat-10xfssj', // Summa/Summe: dieselbe Idee, lateinisch und deutsch
    'spo-5cchb|pol-43kll3', // „Die Linke" auf „Linksherum" meint die Richtung
    // Als Eingabe abwegig: Bayer für Bayes, Bache für Bach, Kanon für Kano, Polen für Pole Position, Bulle/Bully
    'mat-el5eix|nat-1mro6o8', 'kul-27vrlm|nat-1m04gch', 'spo-1nz0i3h|kul-1eekpv4',
    // Ebenso abwegig: „Ein Löwe" für Joachim Löw
    'spo-1hbyeuw|geo-gxsbee',
    // Ebenso abwegig: die Bibel für den Biber, Rubin für Rubik, Argos für Argon, Medien für den Median
    'nat-1ydwbi0|spr-1ebz78q', 'spr-1ebz78q|nat-1ydwbi0', 'nat-1mgw4hd|nat-wdtjdm', 'nat-2d7jz7|kul-1c8z0ib',
    'kul-1c8z0ib|nat-2d7jz7', 'mat-1kuzbbl|pol-fy4snm', 'pol-fy4snm|mat-1kuzbbl',
    // Ebenso abwegig: Rinde für Jochen Rindt, Schwaben für die Schwalbe
    'spo-cpnvan|all-ossyot', 'spo-jjs2iu|all-rg6jsz',
    'spo-1oe2w2h|pol-1ttmnd8', 'pol-1ttmnd8|spo-1oe2w2h',   // Streif / Streik
    // Ebenso abwegig: der Songtitel „Satellite“ für den Mond als Satelliten, die Bierblume für Werner Blum
    'nat-120lh9g|kul-jwxhvr', 'mat-1yo2op1|all-1cexriy',
    // Gutes Deutsch: „das gleiche" ist beim Spiegel ja gleich groß, „Einer" ist das eine
    // Gegenbeispiel, „Gar keines" die fehlende Endung von „sheep" – inhaltlich richtig. Abwegig
    // als Eingabe: die Aktie fürs Aktiv und umgekehrt, die Hobbys für Thomas Hobbes
    'nat-doz9cc|spr-1kt4o2j', 'mat-47qeye|spr-5inmpx', 'spr-1b2pyar|spr-1fsc8jm', 'spr-1b2pyar|spr-qwj2no',
    'spr-3zqmz6|pol-aoncbv', 'pol-aoncbv|spr-3zqmz6', 'all-1a6dsl2|spr-6wv11c',
    // Ebenso abwegig: Hagel für Hagen von Tronje
    'spr-nvq5zl|all-114pxho',
    // Kohlendioxid und Kohlenstoffdioxid sind dasselbe Gas – die Hefe bildet es
    'all-1mvx341|nat-1i179nr',
    // Ebenso abwegig: Schwein für Schwerin oder die Schweiz, „und andere" für Thomas Anders
    'geo-lcc3da|spr-cu0rjq', 'spr-cu0rjq|geo-lcc3da', 'kul-smzyzr|spr-cu0rjq', 'spr-cu0rjq|kul-smzyzr',
    'kul-6q17o9|spr-fqmes1',
    'spo-se0vka|ges-14hpxr6', 'pol-1glb28d|spo-7mlofw', 'spo-7mlofw|pol-1glb28d',
    // Die Kilokalorie ist die Waerme fuer 1 kg Wasser um 1 °C: 4,184 kJ ist dort richtig
    'nat-1sd6f76|all-mwkkwj',
    // Hefe bildet dasselbe Gas, nach dem die Chemiekarten fragen
    'all-1mvx341|nat-rd1kgn', 'all-1mvx341|nat-1i179nr',
    // Die Kurvenkarte im Sprint wendet die Zentripetalkraft der Physik an
    'spo-1f1gop7|nat-1kulgp4', 'nat-1kulgp4|spo-1f1gop7']);
  const durchgerutscht = [];
  let geprueft = 0;
  for (const c of CARDS) {
    if (c.mc) continue;
    const kandidaten = new Set();
    for (const k of kopf(c.a)) for (const f of index.get(k) || []) kandidaten.add(f);
    for (const fremd of kandidaten) {
      if (fremd.id === c.id || fremd.cat + '/' + fremd.sub === c.cat + '/' + c.sub) continue;
      const x = normalize(fremd.a), y = normalize(c.a);
      if (x === y || x.includes(y) || y.includes(x)) continue;
      geprueft++;
      if (bewerte(c, fremd.a) < 0.8 || ERLAUBT.has(`${c.id}|${fremd.id}`)) continue;
      durchgerutscht.push(`${c.id}: „${fremd.a}" (${fremd.id}) galt als „${c.a}" – ${c.q}`);
    }
  }
  assert.ok(geprueft > 30000, `nur ${geprueft} Paare geprueft`);
  assert.deepEqual(durchgerutscht, [], durchgerutscht.slice(0, 10).join('\n'));
});

/* Umgekehrt darf die Strenge nicht dazu führen, dass richtige Antworten mit
   einem Tippfehler reihenweise abgelehnt werden. */
test('ein Tippfehler in der Antwort wird weit überwiegend verziehen', () => {
  let erkannt = 0, abgelehnt = 0;
  for (const c of CARDS) {
    const laengstes = c.a.split(' ').sort((x, y) => y.length - x.length)[0] || '';
    if (laengstes.length < 8) continue;
    const i = Math.floor(laengstes.length * 0.75);
    const vertippt = c.a.replace(laengstes,
      laengstes.slice(0, i) + (laengstes[i] === 'e' ? 'a' : 'e') + laengstes.slice(i + 1));
    similarity(vertippt, c.a) >= 0.8 ? erkannt++ : abgelehnt++;
  }
  const quote = erkannt / (erkannt + abgelehnt);
  assert.ok(quote >= 0.9, `nur ${(quote * 100).toFixed(1)} % der Tippfehler wurden verziehen`);
});

/* Und derselbe Test noch einmal auf dem VORDEREN Viertel. Die Fassung oben
   setzt den Fehler bei 75 Prozent der Wortlaenge und misst damit genau die
   Haelfte, in der die Kopfregel aus quiz.js ohnehin nicht greift – sie stand
   bei 92,8 Prozent, waehrend ein ausgelassener Buchstabe vorn im Wort zu
   2,2 Prozent verziehen wurde. Ein Gegentest, der nur die leichte Haelfte
   misst, meldet Gesundheit und prueft nichts.

   Gemessen 1,4 -> 70,8 Prozent, spaeter durch neue Karten auf 64,9 gesunken:
   Einwortantworten hatten keinen Anker und blieben streng. Seit der Ausnahme
   fuer lange Woerter mit stimmendem Anfang (quiz.js, nach dem Anker-Fall)
   stehen es 97,7 Prozent. Der Boden steht darunter, nicht darauf. Der Rest
   sind kurze Woerter und Fehler in den ersten beiden Buchstaben – dort bleibt
   es mit Absicht streng. */
test('ein Tippfehler vorn im Wort wird ueberwiegend verziehen', () => {
  let erkannt = 0, abgelehnt = 0;
  for (const c of CARDS) {
    const laengstes = c.a.split(' ').sort((x, y) => y.length - x.length)[0] || '';
    if (laengstes.length < 8) continue;
    const i = Math.floor(laengstes.length * 0.25);
    const vertippt = c.a.replace(laengstes,
      laengstes.slice(0, i) + (laengstes[i] === 'e' ? 'a' : 'e') + laengstes.slice(i + 1));
    similarity(vertippt, c.a) >= 0.8 ? erkannt++ : abgelehnt++;
  }
  const quote = erkannt / (erkannt + abgelehnt);
  assert.ok(quote >= 0.95, `nur ${(quote * 100).toFixed(1)} % der Tippfehler vorn wurden verziehen`);
});

/* Der Schraegstrich fiel frueher mit allen Satzzeichen weg: „F = m/a" war dann
   „F = m a" und galt als das Produkt F = m · a. Gefunden beim Schreiben der
   Physikkarten, als die Division als Ablenker mit 1,00 durchging. */
test('ein Bruchstrich zwischen Einzelbuchstaben ist eine Division, kein Produkt', () => {
  const kraft = { q: 'x', a: 'F = m · a', az: ['F = ma'] };
  assert.ok(bewerte(kraft, 'F=ma') >= 0.8, '„F=ma" gilt nicht');
  for (const falsch of ['F = m/a', 'F = m / a', 'F = a/m']) {
    assert.ok(bewerte(kraft, falsch) < 0.8, `„${falsch}" gilt als „F = m · a"`);
  }
  assert.equal(normalize('Rot/Schwarz'), normalize('Rot Schwarz'));
  assert.equal(normalize('343 m/s'), normalize('343 Meter pro Sekunde'));
  /* „½" fiel ersatzlos weg: „E = ½ · m · v²" war dasselbe wie „E = m · v²". */
  const kin = { q: 'x', a: 'E = ½ · m · v²', az: [] };
  assert.ok(bewerte(kin, 'E = 1/2 · m · v²') >= 0.8, '„1/2" gilt nicht als „½"');
  assert.ok(bewerte(kin, 'E = m · v²') < 0.8, 'die Formel ohne ½ gilt als richtig');
  assert.equal(normalize('Vit A'), normalize('Vitamin A'));
  /* Auch mit Index oder Hochzahl am Operanden ist der Strich eine Division. */
  const grav = { q: 'x', a: 'F = G · m₁ · m₂ / r²', az: [] };
  assert.ok(bewerte(grav, 'F = G · m₁ · m₂ · r²') < 0.8, '„· r²" gilt als „/ r²"');
  assert.notEqual(normalize('ρ = m / V'), normalize('= m / V'));
});

/* „-ose" ist der Zucker, „-ase" das Enzym: ein Buchstabe in der hinteren Worthaelfte,
   wo sonst Vertipper verziehen werden. Gefunden hat es der Fremdantworttest, als
   neben „Laktase" eine Karte mit der Antwort „Laktose" dazukam. */
test('Zucker und Enzym gelten nicht als Vertipper voneinander', () => {
  for (const [ein, loesung] of [['Laktose', 'Laktase'], ['Laktase', 'Laktose'],
    ['Maltose', 'Maltase'], ['Amylose', 'Amylase'], ['Saccharose', 'Saccharase']]) {
    assert.ok(similarity(ein, loesung) < 0.8, `„${ein}" gilt als „${loesung}"`);
  }
  for (const [ein, loesung] of [['Laktoze', 'Laktose'], ['Laktse', 'Laktase'], ['Fruktse', 'Fruktose']]) {
    assert.ok(similarity(ein, loesung) >= 0.8, `Vertipper „${ein}" gilt nicht als „${loesung}"`);
  }
});

/* Wer ein Wort aus der Frage abschreibt, hat nicht die Lösung vertippt. */
test('ein aus der Frage abgeschriebenes Wort ist kein Vertipper der Lösung', () => {
  const faelle = [
    [{ q: 'Welche Form fehlt in der Steigerung „bad – … – worst“?', a: 'worse' }, 'worst', 'worse'],
    [{ q: 'Wie schreibt man das britische „colour“ im amerikanischen Englisch?', a: 'color' }, 'colour', 'color'],
    [{ q: 'Welcher Satz garantiert, dass eine stetige Funktion auf [a, b] ein Maximum und ein Minimum annimmt?',
       a: 'Extremwertsatz', az: ['Satz vom Maximum und Minimum'] }, 'Maximum', 'Satz vom Maximum und Minimum'],
    [{ q: 'Wo ist die Hüfte beim Sprintstart im Vergleich zu den Schultern?', a: 'Etwas höher', az: ['Über den Schultern'] },
      'Schultern', 'über den Schultern'],
  ];
  for (const [karte, abgeschrieben, richtig] of faelle) {
    assert.ok(bewerte(karte, abgeschrieben) < 0.8, `„${abgeschrieben}" gilt auf „${karte.q}"`);
    assert.ok(bewerte(karte, richtig) >= 0.8, `„${richtig}" gilt nicht auf „${karte.q}"`);
  }
  // Steht das Wort auch in der Lösung, bleibt es richtig.
  assert.ok(bewerte({ q: 'Was ist schwerer, Blei oder Eisen?', a: 'Blei' }, 'Blei') >= 0.8);
});

/* Die Ausnahme ohne Anker hat drei Sperren – jede einzeln belegt. */
test('Vertipper vorn in langen Einwortantworten: verziehen, aber mit Sperren', () => {
  for (const [eingabe, loesung] of [['Prekrastination', 'Prokrastination'], ['Leenidas', 'Leonidas'],
    ['Die Aueklärung', 'Die Aufklärung'], ['Hammarabi', 'Hammurabi']]) {
    assert.ok(similarity(eingabe, loesung) >= 0.8, `„${eingabe}" sollte als „${loesung}" gelten`);
  }
  // Sperre 1: die ersten beiden Buchstaben – dort sitzen die echten Paare.
  // Sperre 2: kurze Woerter bleiben streng.
  // Sperre 3: ein Wort, das die Sammlung selbst als Antwort fuehrt, ist kein Vertipper.
  for (const [eingabe, loesung] of [['Abduktion', 'Adduktion'], ['efferent', 'afferent'],
    ['Zink', 'Zinn'], ['Expressionismus', 'Impressionismus'], ['Bundestag', 'Bundesrat'],
    ['Erlebnis', 'Ergebnis'], ['Leitungen', 'Leistungen']]) {
    assert.ok(similarity(eingabe, loesung) < 0.8, `„${eingabe}" ging als „${loesung}" durch`);
  }
});

/* Vertauschte Aussagen sind der häufigste Ablenkertyp der Sammlung. Sie stimmen
   zeichenweise zu über 90 Prozent mit der Lösung überein und meinen das Gegenteil. */
test('vertauschte Aussagen gelten nicht als richtig', () => {
  const faelle = [
    ['Masse ist eine Kraft, Gewicht ist ortsunabhängig', 'Masse ist ortsunabhängig, Gewicht ist eine Kraft'],
    ['kW ist Energie, kWh ist Leistung', 'kW ist Leistung, kWh ist Energie'],
    ['Ag', 'Au'],
    ['Ludwig XVI.', 'Ludwig XIV.'],
    ['Kupfer und Zink', 'Kupfer und Zinn'],
    ['Das Training der intermuskulären Koordination', 'Das Training der intramuskulären Koordination'],
    ['Den Expressionismus', 'Den Impressionismus'],
    ['4 geteilt durch 3', '3 geteilt durch 4'],
  ];
  for (const [eingabe, loesung] of faelle) {
    const v = similarity(eingabe, loesung);
    assert.ok(v < 0.8, `„${eingabe}" ging als „${loesung}" durch (${v.toFixed(2)})`);
  }
});

/* Die Gegenrichtung zur Strenge: richtige Antworten in ueblichen Schreibvarianten
   muessen durchgehen, sonst wird die freie Eingabe zur Schikane. */
test('uebliche Schreibvarianten einer richtigen Antwort gelten', () => {
  const varianten = [
    ['klein geschrieben', (a) => a.toLowerCase()],
    ['Punkt am Ende', (a) => a + '.'],
    ['ohne Artikel vorn', (a) => a.replace(/^(Der|Die|Das|Ein|Eine|Den|Dem)\s+/, '')],
    ['Umlaute umschrieben', (a) => a.replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')],
    ['ohne nachgestellten Klammerzusatz', (a) => a.replace(OHNE_ZUSATZ, '').trim()],
  ];
  for (const [name, wandeln] of varianten) {
    const daneben = [];
    for (const c of CARDS) {
      const v = wandeln(c.a);
      if (!v || v === c.a || v.length < 2) continue;
      if (similarity(v, c.a) < 0.8) daneben.push(`„${v}" gegen „${c.a}"`);
    }
    assert.deepEqual(daneben, [], `${name}: ${daneben.slice(0, 3).join(' · ')}`);
  }
});

/* Ein nachgestellter Klammerzusatz erläutert nur – verlangt wird er nicht.
   Wer ihn aber mit einer falschen Zahl hinschreibt, bekommt kein Häkchen: Das
   ist eine Aussage über die Zahl, und sie ist falsch. */
test('der Klammerzusatz ist freiwillig, eine falsche Zahl darin aber nicht egal', () => {
  assert.ok(similarity('Stickstoff', 'Stickstoff (78 %)') >= 0.8, 'knappe Form muss gelten');
  assert.ok(similarity('Stickstoff (78 %)', 'Stickstoff (78 %)') >= 0.8, 'volle Form muss gelten');
  assert.ok(similarity('Stickstoff (21 %)', 'Stickstoff (78 %)') < 0.8, 'falsche Zahl im Zusatz');
  assert.ok(similarity('Sauerstoff', 'Stickstoff (78 %)') < 0.8, 'falsches Gas');
});

/* Der teuerste Fehler des Schedulers: Wer nach dem Tagestraining noch ein paar
   Extra-Runden macht, uebt Karten, die noch gar nicht faellig sind. Rechnete das
   Wachstum allein aus dem alten Intervall mal Leichtigkeitsfaktor, sprang die
   schwaechste Karte an EINEM Tag von einem Tag auf ein Jahr - und galt danach als
   gefestigt. Genau die Karte, die man nacharbeiten wollte. */
test('eine Karte vor ihrem Termin waechst nur anteilig', () => {
  const t = todayNum();
  // Zehn Tage geplant, erst einer vergangen: fast kein Wachstum
  const frueh = schedule({ ...fresh(), reps: 4, iv: 10, ef: 2.5, due: t + 9 }, GOOD, { jitter: false });
  assert.ok(frueh.iv <= 13, `nach einem von zehn Tagen wuchs das Intervall auf ${frueh.iv}`);
  // Derselbe Zustand, aber der Termin ist da: volles Wachstum
  const reif = schedule({ ...fresh(), reps: 4, iv: 10, ef: 2.5, due: t }, GOOD, { jitter: false });
  assert.ok(reif.iv >= 20, `am Termin sollte es deutlich wachsen, war ${reif.iv}`);
});

test('mehrere Extra-Runden am selben Tag schieben eine Karte nicht ins nächste Jahr', () => {
  let s = { ...fresh(), reps: 4, iv: 1, ef: 2.5, due: todayNum() };
  for (let i = 0; i < 8; i++) s = schedule(s, EASY);          // achtmal hintereinander, ohne Tageswechsel
  assert.ok(s.iv <= 14, `nach acht Extra-Runden an einem Tag stand das Intervall bei ${s.iv} Tagen`);
  assert.ok(strength(s) < 0.6, `die Karte gilt nach ${s.iv} Tagen bereits als gefestigt`);
});

test('eine frühe Antwort zieht den Termin nie nach vorn', () => {
  const t = todayNum();
  for (const g of [HARD, GOOD, EASY]) {
    const vorher = { ...fresh(), reps: 3, iv: 30, ef: 2.3, due: t + 25 };
    const nachher = schedule(vorher, g);
    assert.ok(nachher.due >= vorher.due,
      `Termin rutschte von ${vorher.due} auf ${nachher.due} bei Bewertung ${g}`);
  }
});

/* Das Einpflegeskript ordnet neue Karten ueber ihr Teilgebiet einer Datei zu.
   Teilgebiete sind aber NICHT eindeutig – „Verfahren erkennen" gibt es in
   Mathematik und in Sport. Die fruehere Fassung nahm stillschweigend die erste
   Datei und haette Sportkarten in data/mat.js abgelegt. */
test('mehrdeutige Teilgebiete werden beim Einpflegen nicht geraten', () => {
  const mehrfach = new Map();
  for (const c of CARDS) {
    if (!mehrfach.has(c.sub)) mehrfach.set(c.sub, new Set());
    mehrfach.get(c.sub).add(c.cat);
  }
  const strittig = [...mehrfach].filter(([, cats]) => cats.size > 1);
  assert.ok(strittig.length > 0,
    'Der Test braucht ein Teilgebiet, das in mehreren Themen vorkommt');
  const [sub, cats] = strittig[0];
  const [einThema] = [...cats];

  const karte = (extra) => ({ q: 'Pruefsatz ' + extra.marke + ' fuer den Einpflegetest?',
    a: 'Antwort', s: sub, d: 2, t: 'Kontext fuer den Pruefsatz.', w: ['B', 'C', 'D'], ...extra });
  const daten = { gebiete: [{ cards: [
    karte({ marke: 'ohne' }),
    karte({ marke: 'mit', cat: einThema }),
    karte({ marke: 'falsch', cat: [...CARDS.reduce((s2, c) => s2.add(c.cat), new Set())]
      .find(k => !cats.has(k)) }),
  ] }] };
  const datei = join(mkdtempSync(join(tmpdir(), 'einpflegen-')), 'ergebnis.json');
  writeFileSync(datei, JSON.stringify(daten));
  const aus = execFileSync(process.execPath,
    ['scripts/merge-cards.mjs', datei, '--dry'], { encoding: 'utf8' });

  assert.match(aus, /Feld cat noetig/, 'ohne Thema muss die Karte abgewiesen werden');
  assert.match(aus, /gibt es nicht im Thema/, 'falsches Thema muss abgewiesen werden');
  assert.match(aus, new RegExp(`data/${einThema}\\.js\\s+\\+1`),
    'mit richtigem Thema landet genau eine Karte in der richtigen Datei');
  assert.match(aus, /1 Karten wären ergänzt, 2 abgewiesen/);
});

/* Bei einem eindeutigen Teilgebiet gewann frueher die Eindeutigkeit, und ein
   ausdrueckliches Feld cat wurde stillschweigend ignoriert. Eine Karte, die
   „Sport" sagt und ein Teilgebiet aus Mathematik traegt, landete wortlos in
   data/mat.js - wer beides angibt und sich widerspricht, will davon erfahren. */
test('ein widersprechendes Thema wird auch bei eindeutigem Teilgebiet abgewiesen', () => {
  const themen = new Map();
  for (const c of CARDS) {
    if (!themen.has(c.sub)) themen.set(c.sub, new Set());
    themen.get(c.sub).add(c.cat);
  }
  const [sub, cats] = [...themen].find(([, k]) => k.size === 1);
  const eigenes = [...cats][0];
  const fremdes = [...new Set(CARDS.map(c => c.cat))].find(k => k !== eigenes);

  const karte = (extra) => ({ q: 'Widerspruchsprobe ' + extra.marke + '?', a: 'Antwort',
    s: sub, d: 2, t: 'Kontext.', w: ['B', 'C', 'D'], ...extra });
  const daten = { gebiete: [{ cards: [
    karte({ marke: 'passt', cat: eigenes }),
    karte({ marke: 'widerspricht', cat: fremdes }),
    karte({ marke: 'erfunden', cat: 'gibtsnicht' }),
  ] }] };
  const datei = join(mkdtempSync(join(tmpdir(), 'thema-')), 'ergebnis.json');
  writeFileSync(datei, JSON.stringify(daten));
  const aus = execFileSync(process.execPath,
    ['scripts/merge-cards.mjs', datei, '--dry'], { encoding: 'utf8' });

  assert.match(aus, /gibt es nicht im Thema/, 'das widersprechende Thema muss auffallen');
  assert.match(aus, /unbekanntes Thema/, 'ein erfundenes Thema muss auffallen');
  assert.match(aus, /1 Karten wären ergänzt, 2 abgewiesen/, aus);
});

/* Ein Zeilenumbruch im Kartentext stand roh in einer Zeichenkette mit doppelten
   Anfuehrungszeichen: data/*.js war damit syntaktisch kaputt, und die App zeigte
   nach dem naechsten Start nur noch eine weisse Seite. Auffallen wuerde das erst
   im Browser - die Pruefskripte lesen die Datei ja gar nicht mehr ein. */
test('Zeilenumbrüche und Anführungszeichen überstehen das Einpflegen', () => {
  const zaehler = new Map();
  for (const c of CARDS) {
    if (!zaehler.has(c.sub)) zaehler.set(c.sub, new Set());
    zaehler.get(c.sub).add(c.cat);
  }
  const [eindeutig] = [...zaehler].find(([, cats]) => cats.size === 1);

  const daten = { gebiete: [{ cards: [{
    q: 'Pruefsatz mit\nUmbruch und\tTabulator?',
    a: 'Eine Antwort mit "Anführung" und \\ Schrägstrich',
    s: eindeutig, d: 2,
    t: 'Erste Zeile\nZweite Zeile.', w: ['B', 'C', 'D'],
  }] }] };
  const datei = join(mkdtempSync(join(tmpdir(), 'umbruch-')), 'ergebnis.json');
  writeFileSync(datei, JSON.stringify(daten));
  const aus = execFileSync(process.execPath,
    ['scripts/merge-cards.mjs', datei, '--dry'], { encoding: 'utf8' });

  const zeile = aus.split('\n').find(z => z.startsWith('{q:"'));
  assert.ok(zeile, `keine Kartenzeile in der Vorschau:\n${aus}`);
  let gelesen;
  assert.doesNotThrow(() => { [gelesen] = new Function('return [' + zeile.replace(/,$/, '') + ']')(); },
    `die erzeugte Zeile parst nicht: ${zeile}`);
  assert.equal(gelesen.q, 'Pruefsatz mit Umbruch und Tabulator?');
  assert.equal(gelesen.t, 'Erste Zeile Zweite Zeile.');
  assert.equal(gelesen.a, 'Eine Antwort mit "Anführung" und \\ Schrägstrich');
});

/* Bei manchen Antworten nennt die Loesung eine MENGE – die vier DNA-Basen, die
   fuenf Verfassungsorgane. Wer sie in anderer Folge tippt, hat recht. Bei anderen
   ist die Reihenfolge die ganze Antwort: der Modellierungskreislauf, die PECH-
   Regel, die Rangfolge beim Skat. Das laesst sich nicht rechnen, es steht als
   Kennzeichen ug an der Karte. Beide Seiten muessen halten. */
test('bei Mengenantworten zaehlt die Reihenfolge nicht', () => {
  const mengen = CARDS.filter(c => c.ug);
  assert.ok(mengen.length >= 20, `nur ${mengen.length} Mengenkarten`);
  for (const c of mengen) {
    const teile = c.a.split(/,| und /).map(t => t.trim()).filter(Boolean);
    const gedreht = [...teile].reverse().join(', ');
    assert.ok(bewerte(c, gedreht) >= 0.8,
      `${c.id}: „${gedreht}" gilt nicht als „${c.a}"`);
  }
});

/* Die Karten stehen hier mit ihrem Fragetext. Das ist Absicht und keine
   Nachlaessigkeit: Wird eine dieser Fragen umformuliert, faellt der Test aus und
   zwingt dazu, die Reihenfolgeeigenschaft an der neuen Fassung nachzupruefen.
   Genau das ist einmal passiert, als die Skatkarte ihre Richtungsangabe bekam. */
test('bei Abfolgen bleibt die Reihenfolge die Antwort', () => {
  const abfolgen = [
    'Welche Schritte umfasst der Modellierungskreislauf?',
    'In welcher Reihenfolge schwimmt man die Lagen im Einzel-Lagenschwimmen?',
    'Welche Farben hat die deutsche Flagge von oben nach unten?',
    'Was ist die PECH-Regel bei Sportverletzungen?',
    'Welche Rangfolge haben die Kartenfarben beim Skat, vom niedrigsten zum höchsten Grundwert?',
    'Wie lauten die ersten zehn Primzahlen?',
  ];
  for (const frage of abfolgen) {
    const c = CARDS.find(x => x.q === frage);
    assert.ok(c, `Karte fehlt: ${frage}`);
    assert.ok(!c.ug, `${c.id} ist faelschlich als Menge gekennzeichnet`);
    const teile = c.a.split(/,| und /).map(t => t.trim()).filter(Boolean);
    const gedreht = [...teile].reverse().join(', ');
    assert.ok(bewerte(c, gedreht) < 0.8,
      `${c.id}: umgekehrte Reihenfolge gilt faelschlich als richtig`);
  }
});

/* Ein Fehler im Duell zieht die Karte ins naechste Tagestraining. Dabei muss der
   Anker „due − iv = letzte Abfrage" wahr bleiben – sonst gilt eine Karte, die
   nach zehn Tagen nachweislich gescheitert ist, morgen als puenktlich
   abgefragte 30-Tage-Karte, und die vom Duell-Loesungstext geprimte richtige
   Antwort treibt das Intervall auf rund 75 Tage. */
test('nach einem Duell-Fehler ist das Intervall auf die verstrichene Zeit gedeckelt', () => {
  const t = todayNum();
  // Vor 10 Tagen gelernt, Intervall 30 – also in 20 Tagen faellig
  const cs = { ef: 2.5, iv: 30, due: t + 20, reps: 4, lapses: 0, seen: 6, ok: 5, last: 1 };
  const nach = nachDuellFehler(cs, t);
  assert.equal(nach.due, t, 'die Karte muss heute faellig sein');
  assert.equal(nach.iv, 10, 'das Intervall ist die wirklich verstrichene Zeit');
  assert.equal(nach.due - nach.iv, cs.due - cs.iv, 'der Anker letzte Abfrage bleibt wahr');
  // Das naechste korrekte Wachstum rechnet aus 10 Tagen, nicht aus 30
  const danach = schedule(nach, GOOD, { jitter: false });
  assert.ok(danach.iv <= Math.round(10 * 2.5) + 1,
    `Wachstum aus dem echten Abstand: iv=${danach.iv} statt hoechstens 26`);

  // Ueberfaellige Karte: nie verlaengern, das alte Intervall bleibt stehen
  const spaet = { ef: 2.5, iv: 5, due: t - 3, reps: 3, lapses: 0, seen: 4, ok: 3, last: 1 };
  assert.equal(nachDuellFehler(spaet, t).iv, 5, 'ueberfaellig bleibt beim alten Intervall');

  // Heute gelernt, morgen faellig: Intervall faellt auf null, naechster Termin morgen
  const frisch = { ef: 2.5, iv: 1, due: t + 1, reps: 1, lapses: 0, seen: 1, ok: 1, last: 1 };
  const f = nachDuellFehler(frisch, t);
  assert.equal(f.iv, 0);
  const fDanach = schedule(f, GOOD, { jitter: false });
  assert.ok(fDanach.iv >= 1 && fDanach.due > t, 'auch aus null waechst ein gueltiger Termin');
});

test('der deutsche Tausenderpunkt macht die richtige Zahl nicht falsch', () => {
  // normalize zerlegte „3.600" zu „3 600", waehrend der Nutzer „3600" tippt -
  // die exakt richtige Zahl galt dann als glatt falsch. Auf dem Handy tippt
  // praktisch niemand Tausenderpunkte.
  assert.equal(normalize('3.600'), normalize('3600'));
  assert.equal(normalize('1 zu 13.983.816'), normalize('1 zu 13983816'));
  assert.equal(bewerte({ a: '3.600' }, '3600'), 1);
  assert.equal(bewerte({ a: '300.000 km/s' }, '300000 km/s'), 1);
  // Das Dezimalkomma bleibt davon unberuehrt - es trennt keine Tausender.
  assert.notEqual(normalize('3,14'), normalize('314'));
  // Und eine wirklich andere Zahl bleibt falsch.
  assert.ok(bewerte({ a: '3.600' }, '3700') < 0.6);
});

test('Durch, mal und wurzel gelten nur dort als Rechenzeichen, wo Zahlen stehen', () => {
  /* Drei der acht Operatorwoerter sind zugleich gewoehnliche deutsche Woerter.
     Zaehlten sie immer mit, fiel die natuerliche Kurzantwort hart durch. */
  assert.ok(bewerte({ a: 'Durch Eindampfen' }, 'Eindampfen') >= 0.6,
    'die Kurzform darf hoechstens knapp daneben sein, nicht glatt falsch');
  assert.ok(bewerte({ a: 'Durch quadratische Ergänzung' }, 'quadratische Ergänzung') >= 0.6);
  assert.ok(bewerte({ a: 'Wurzel aus der Summe aller Komponentenquadrate' },
    'aus der Summe aller Komponentenquadrate') >= 0.6);
  // Wo Zahlen im Spiel sind, trennt die Regel weiterhin scharf.
  assert.ok(bewerte({ a: 'a2 plus b2' }, 'a2 minus b2') <= 0.5);
  assert.ok(bewerte({ a: 'Grundseite mal Höhe geteilt durch 2' },
    'Grundseite geteilt Höhe geteilt durch 2') <= 0.5);
});

test('Eine Abkuerzung braucht einen Beleg: leere Uebereinstimmung gilt nicht', () => {
  /* Zwei Filter zusammen konnten eine Uebereinstimmung aus dem Nichts erzeugen.
     Getippt „Lehre" gegen die Loesung „Mit werden": links faellt „Lehre" als
     Klassifikator weg, rechts „werden" als Bindewort - uebrig bleibt auf beiden
     Seiten nichts, und die Abkuerzung meldete trotzdem 0,95. Gemessen galten so
     zehn voellig fremde Eingaben auf der Karte „Nur eine" als richtig. */
  assert.ok(bewerte({ a: 'Mit „werden“' }, 'Lehre') < 0.8,
    '„Lehre" ist keine Antwort auf „Mit werden"');
  for (const unsinn of ['Lehre', 'Satz', 'Regel', 'Formel', 'Gesetz', 'Prinzip'])
    assert.ok(bewerte({ a: 'Nur eine' }, unsinn) < 0.8, `„${unsinn}" ist keine Antwort auf „Nur eine"`);

  // Die Abkuerzung selbst muss weiter greifen - dort ist der Beleg vorhanden.
  assert.ok(bewerte({ a: 'Satz des Pythagoras' }, 'Pythagoras') >= 0.9,
    'das tragende Wort wurde wiedergefunden, der Klassifikator darf fehlen');
  assert.ok(bewerte({ a: 'Das Gesetz von Ohm' }, 'Ohm') >= 0.9);
  assert.ok(bewerte({ a: 'Die Regel von Sarrus' }, 'Sarrus') >= 0.9);

  /* Nebenbefund derselben Messung: „Nur eine" schrumpft in normalize() auf
     „nur" - „eine" ist ein Fuellwort. Die naheliegende Eingabe fiel damit auf 0.
     Betroffen war genau eine Karte im ganzen Bestand, sie hat jetzt az. */
  const china = BY_ID ? [...CARDS].find(c => c.a === 'Nur eine') : null;
  assert.ok(china && bewerte(china, 'Eine') >= 0.9, '„Eine" muss auf „Nur eine" zaehlen');
  assert.ok(bewerte(china, '1') >= 0.9, '„1" muss auf „Nur eine" zaehlen');
});

test('Ein einleitendes Verhaeltniswort der Loesung darf fehlen', () => {
  /* „Woraus wird Tofu hergestellt?" hat die Loesung „Aus Sojabohnen". Wer
     „Sojabohnen" tippt, hat recht und bekam trotzdem 0,60. Artikel erledigte
     FUELLWOERTER laengst, die Verhaeltniswoerter fehlten dort - gemessen waren
     davon 75 der 2048 Karten betroffen. */
  for (const [loesung, kurz] of [['Aus Sojabohnen', 'Sojabohnen'], ['Aus Italien', 'Italien'],
                                 ['Auf dem Sinai', 'dem Sinai'], ['Mit einer Steinschleuder', 'einer Steinschleuder'],
                                 ['An seiner extremen Härte', 'seiner extremen Härte']])
    assert.ok(bewerte({ a: loesung }, kurz) >= 0.8, `„${kurz}" gilt nicht als „${loesung}"`);

  /* Warum das hier sitzt und nicht in FUELLWOERTER: Dort verschwaende das Wort
     ueberall, auch in der Eingabe - „Vor Christus" und „Nach Christus" waeren
     dann dasselbe. Hier faellt nur das erste Wort der LOESUNG weg. */
  assert.ok(bewerte({ a: 'Vor Christus' }, 'Nach Christus') < 0.8,
    'das Verhaeltniswort der Eingabe zaehlt weiter');

  /* „Als", „Ab" und „Bis" fehlten: 12 Karten lehnten ihren eigenen Kern ab, etwa
     „Weißer Zwerg" auf „Als Weißer Zwerg" oder „14 Jahren" auf „Ab 14 Jahren".
     Das gebeugte Possessivpronomen („seiner", „ihren") stoert wie ein Artikel -
     „Extreme Härte" auf „An seiner extremen Härte" gab 0,60. „Seine" und „Ihre"
     bleiben stehen, sonst verschwaende der Fluss aus „Die Seine". */
  for (const [loesung, kurz] of [['Als Weißer Zwerg', 'Weißer Zwerg'], ['Ab 14 Jahren', '14 Jahren'],
                                 ['Bis 20 Jahre', '20 Jahre'], ['An seiner extremen Härte', 'Extreme Härte']])
    assert.ok(bewerte({ a: loesung }, kurz) >= 0.8, `„${kurz}" gilt nicht als „${loesung}"`);
  assert.ok(bewerte({ a: 'Die Seine' }, 'Seine') >= 0.8, 'der Fluss Seine bleibt eine Antwort');
  assert.ok(bewerte({ a: 'Die Seine' }, 'Loire') < 0.8, 'und ein anderer Fluss bleibt falsch');
  assert.ok(bewerte({ a: 'Ab 18 Jahren' }, 'Bis 18 Jahren') < 0.8,
    '„Bis" in der Eingabe widerspricht „Ab" in der Loesung');
});

test('Grad Celsius und km/h duerfen fehlen oder anders geschrieben sein', () => {
  /* „°C" wird zu „grad celsius", und „celsius" stand nicht bei den Einheiten:
     „100" auf „100 °C" gab 0,19, sogar „100 Grad" nur 0,50. Bei „km/h" hielt
     das „pro" aus „kilometer pro stunde" die blosse Zahl auf. */
  for (const [loesung, eingabe] of [['100 °C', '100'], ['100 °C', '100 Grad'], ['4 °C', '4 Grad'],
                                    ['Etwa 200 km/h', '200'], ['Etwa 200 km/h', '200 Stundenkilometer'],
                                    ['50 km/h', '50 kmh']])
    assert.ok(bewerte({ a: loesung }, eingabe) >= 0.8, `„${eingabe}" gilt nicht als „${loesung}"`);
  // Eine andere Einheit oder Zahl bleibt falsch.
  for (const [loesung, eingabe] of [['100 °C', '100 Grad Fahrenheit'], ['100 °C', '90 Grad'],
                                    ['Etwa 200 km/h', '200 m/s'], ['4 °C', '0 Grad']])
    assert.ok(bewerte({ a: loesung }, eingabe) < 0.8, `„${eingabe}" gilt faelschlich als „${loesung}"`);
});

test('Jahreszahl mit „im Jahr", Tausender mit Leerzeichen, Dezimalpunkt', () => {
  /* „im Jahr 1492" fiel bei 53 Karten durch (0,44), „300 000 km/s" bei 12, und
     „42.195 km" auf „42,195 km" bei 7. Der Punkt ist im Deutschen aber auch
     Tausendertrenner - diese Lesart gilt nur, wo die Loesung genau diese Ziffern
     mit Komma hat. */
  for (const [loesung, eingabe] of [['1492', 'im Jahr 1492'], ['1492', 'im Jahre 1492'],
                                    ['300.000 km/s', '300 000 km/s'], ['10.000', '10 000'],
                                    ['42,195 km', '42.195 km'], ['4,184 kJ', '4.184 kJ']])
    assert.ok(bewerte({ a: loesung }, eingabe) >= 0.8, `„${eingabe}" gilt nicht als „${loesung}"`);
  for (const [loesung, eingabe] of [['1492', 'im Jahr 1493'], ['300.000 km/s', '30 000 km/s'],
                                    ['42,195 km', '42.159 km'], ['3,6', '3.600'], ['10.000', '1 000']])
    assert.ok(bewerte({ a: loesung }, eingabe) < 0.8, `„${eingabe}" gilt faelschlich als „${loesung}"`);
});

test('Ein Datum ohne Jahr darf in Ziffern stehen', () => {
  /* „3.10." auf „3. Oktober" gab 0,22, „17.06." auf „Am 17. Juni" 0,50. Mit
     Jahr ging es laengst. Ohne Schlusspunkt ist „14.3" mehrdeutig und gilt nur
     als Datum, wenn der Monat in der Loesung steht. */
  for (const [loesung, eingabe] of [['3. Oktober', '3.10.'], ['3. Oktober', '03.10.'],
                                    ['Am 17. Juni', '17.06.'], ['14. März', '14.3'], ['Am 6. Dezember', 'Am 6.12']])
    assert.ok(bewerte({ a: loesung }, eingabe) >= 0.8, `„${eingabe}" gilt nicht als „${loesung}"`);
  for (const [loesung, eingabe] of [['3. Oktober', '3.11.'], ['14. März', '14.4'], ['3,1', '3.10']])
    assert.ok(bewerte({ a: loesung }, eingabe) < 0.8, `„${eingabe}" gilt faelschlich als „${loesung}"`);
  assert.ok(bewerte({ a: '3,14' }, '3.14') >= 0.8, 'eine Dezimalzahl bleibt eine Dezimalzahl');
});

test('Ein Datum darf mit „Am" beginnen, auch wenn die Loesung es nicht tut', () => {
  /* „Am 1. September 1939" auf „1. September 1939" gab 0,60 – bei allen zwoelf
     Karten, deren Antwort ein Datum ist. Nur vor einer Zahl: „am Main" bleibt. */
  for (const [loesung, eingabe] of [['1. September 1939', 'Am 1. September 1939'],
                                    ['9. November 1989', 'am 9.11.1989'], ['3. Oktober', 'Am 3.10.']])
    assert.ok(bewerte({ a: loesung }, eingabe) >= 0.8, `„${eingabe}" gilt nicht als „${loesung}"`);
  assert.ok(bewerte({ a: '1. September 1939' }, 'Am 3. September 1939') < 0.8, 'ein falscher Tag bleibt falsch');
  assert.equal(normalize('Am Main'), 'am main', '„am" faellt nur vor einer Zahl weg');
  // Vor einem Monat ist die Eins ein Tag und kein Artikel: „1. März" ist nicht „März".
  assert.ok(bewerte({ a: 'März' }, 'Am 1. März') < 0.8, '„Am 1. März" gilt faelschlich als „März"');
  // Vor einem Zählwort ebenso: „1. Buch Mose" ist nicht „Mose" (der Prophet ist kein Buch).
  assert.ok(bewerte({ a: 'Genesis', az: ['1. Buch Mose'] }, 'Mose') < 0.8, '„Mose" gilt faelschlich als „1. Buch Mose"');
  assert.ok(bewerte({ a: 'Genesis', az: ['1. Buch Mose'] }, '1. Buch Mose') >= 0.8, '„1. Buch Mose" gilt nicht mehr');
});

test('Umlaute ohne Punkte gelten, wenn die Eingabe keinen Umlaut enthaelt', () => {
  /* „Turkisch fur Anfanger" gab 0,60 – auf einer englischen Tastatur tippt man so.
     „ue" fuer „ü" ging laengst, der Buchstabe ohne Punkte nicht. */
  for (const [loesung, eingabe] of [['Türkisch für Anfänger', 'Turkisch fur Anfanger'],
                                    ['Thomas Müller', 'Thomas Muller'], ['Düsseldorf', 'Dusseldorf'],
                                    ['Österreich', 'Osterreich']])
    assert.ok(bewerte({ a: loesung }, eingabe) >= 0.8, `„${eingabe}" gilt nicht als „${loesung}"`);
  // Wer selbst einen Umlaut tippt, meint ihn: „Bär" ist nicht „Bar".
  assert.ok(bewerte({ a: 'Bar' }, 'Bär') < 0.8, '„Bär" gilt faelschlich als „Bar"');
});

test('Messgeraet und App teilen dieselbe Nachsicht', () => {
  /* scripts/abdeckung.mjs hielt eine eigene Kopie der Verhaeltniswoerter und
     kannte den Klammerzusatz gar nicht. Die Kopie war laengst veraltet: „an"
     fehlte. Gemessen waren zwei von 18 gemeldeten Luecken deshalb gar keine -
     die Karten „An Oder und Neisse" und „Stickstoff (78 %)" gab es laengst.
     Die Muster sind jetzt exportiert, damit es nur eine Quelle gibt. */
  assert.ok(OHNE_ZUSATZ instanceof RegExp && OHNE_VORWORT instanceof RegExp,
    'beide Muster muessen exportiert bleiben - sonst faellt die Messung zurueck auf eine Kopie');
  assert.equal('Stickstoff (78 %)'.replace(OHNE_ZUSATZ, ''), 'Stickstoff');
  for (const w of ['an', 'aus', 'auf', 'mit', 'nach', 'bei', 'vor', 'unter'])
    assert.ok(OHNE_VORWORT.test(`${w} Oder und Neiße`), `„${w}" fehlt in OHNE_VORWORT`);
  assert.ok(!OHNE_VORWORT.test('Anden'), 'nur ganze Woerter, nicht Wortanfaenge');
});

test('Getippte Formeln zaehlen wie gesetzte: ^2 ist ², sqrt ist Wurzel, der Strich ein Strich', () => {
  /* Kein deutsches Tastenfeld hat ², ³, √ oder den Ableitungsstrich U+2032. Die
     Karten setzen sie, der Nutzer tippt ^2, sqrt und '. Vorher wurde ² zur
     Ziffer und ^ zu „hoch" - dieselbe Potenz in zwei Woertern. Gemessen vor der
     Reparatur: „3x^2" auf „3x²" 0,33, „x^3" auf „x³" 0,25, „sqrt(2)" auf „√2"
     0,38, die Produktregel mit ASCII-Strich 0,59. Ein Mathelehrer, der am Handy
     seine Ableitung tippt, galt als falsch. */
  for (const [a, tipp] of [['3x²', '3x^2'], ['a² + b² = c²', 'a^2 + b^2 = c^2'], ['x³', 'x^3'],
                           ['√2', 'sqrt(2)'], ['u′·v + u·v′', "u'*v + u*v'"], ['f′(x₀) = 0', "f'(x0) = 0"],
                           ['371.000 km²', '371000 km^2'], ['371.000 km²', '371000 km2']])
    assert.ok(bewerte({ a }, tipp) >= 0.8, `„${tipp}" gilt nicht als „${a}"`);
  // Ein Exponent, der keine Ziffer ist, bleibt „hoch" - e^x ist nicht ex.
  assert.ok(bewerte({ a: 'e^x' }, 'e hoch x') >= 0.8);
  assert.ok(bewerte({ a: 'e^x' }, 'ex') < 0.8, '„ex" ist nicht e hoch x');
  // Die Rechenzeichen tragen weiter Bedeutung.
  assert.ok(bewerte({ a: 'a² + b² = c²' }, 'a^2 - b^2 = c^2') < 0.8, 'minus ist nicht plus');
});

test('Der Formelkopf ist keine Antwort: „A = π · r²" gilt auch als „π·r²"', () => {
  /* Der Kopf benennt die Groesse, die Formel ist die Antwort. Wer die
     Kreisflaeche als „pi*r^2" tippt, hat sie gewusst - und bekam 0,17. */
  assert.ok(bewerte({ a: 'A = π · r²' }, 'π·r²') >= 0.8);
  assert.ok(bewerte({ a: 'A = π · r²' }, 'pi*r^2') >= 0.8);
  assert.ok(bewerte({ a: 'V = (4/3) · π · r³' }, '4/3*pi*r^3') >= 0.8);
  assert.ok(bewerte({ a: 'A = π · r²' }, '2*pi*r') < 0.8, 'der Umfang ist nicht die Flaeche');
  assert.ok(OHNE_FORMELKOPF instanceof RegExp, 'das Muster muss exportiert bleiben - das Messgeraet teilt es');
});

test('getipptes Bindestrich-Minus vor einem Buchstaben ist ein Vorzeichen, kein Trennzeichen', () => {
  // Vieta: x1·x2 = q. Wer „-q" tippt, meint den Ablenker −q und darf nicht als richtig gelten.
  assert.ok(bewerte({ a: 'q' }, '-q') < 0.8, '„-q" gilt nicht als „q"');
  assert.ok(bewerte({ a: '−q' }, '-q') >= 0.8, '„-q" gilt als „−q"');
  assert.ok(bewerte({ a: '−1' }, '-1') >= 0.8, 'Ziffern wie bisher');
  assert.ok(bewerte({ a: 'Yerkes-Dodson-Gesetz' }, 'Yerkes-Dodson Gesetz') >= 0.8, 'Bindestriche im Wort bleiben Trenner');
});

test('eine Klammer, die am Wort klebt, ist Teil der Formel und kein Zusatz', () => {
  // „a^(m+n)" endet mit einer Klammer, aber „a^" ist keine Antwort. Nur ein
  // durch Leerzeichen abgesetzter Zusatz wie „Erythropoetin (EPO)" ist freiwillig.
  assert.ok(similarity('a^', 'a^(m+n)') < 0.8, '„a^" darf nicht als „a^(m+n)" gelten');
  assert.ok(similarity('P(AnB)/P', 'P(A∩B)/P(B)') < 0.8, 'abgeschnittene Formel gilt nicht');
  assert.ok(similarity('Erythropoetin', 'Erythropoetin (EPO)') >= 0.8, 'abgesetzter Zusatz bleibt freiwillig');
});

/* Das Werkzeug, mit dem geprüfte Korrekturen eingepflegt werden. Es fasst
   Kartenzeilen als Text an – deshalb muss belegt sein, dass es das eine Feld
   trifft und die übrigen unangetastet lässt. */
const { ersetzeInZeile, kennung } = await import('../scripts/karte-aendern.mjs');
const ZEILE = '{q:"Wie lang ist ein Marathon?",a:"42,195 km",s:"Rekorde",d:1,t:"Alt.",w:["40 km","42 km","45 km"]},';

test('ändert genau ein Feld und lässt die anderen stehen', () => {
  const neu = ersetzeInZeile(ZEILE, 't', 'Neuer Kontext.');
  assert.ok(neu.includes('t:"Neuer Kontext."'), 't ist ersetzt');
  assert.ok(neu.includes('a:"42,195 km"'), 'a bleibt');
  assert.ok(neu.includes('w:["40 km","42 km","45 km"]'), 'w bleibt');
  assert.equal(neu.split(',t:').length, 2, 't kommt genau einmal vor');
});

test('eine neue Frage hinterlegt den alten Wortlaut als p', () => {
  // Ohne p bekäme die Karte eine neue Kennung und der Lernstand bliebe an der alten hängen.
  const neu = ersetzeInZeile(ZEILE, 'q', 'Wie lang ist ein Marathonlauf?');
  assert.ok(neu.startsWith('{q:"Wie lang ist ein Marathonlauf?",p:"Wie lang ist ein Marathon?",'));
  assert.throws(() => ersetzeInZeile(neu, 'q', 'Noch anders'), /schon ein p/);
});

test('Nebenschreibweisen werden ergänzt, nicht ersetzt', () => {
  const eins = ersetzeInZeile(ZEILE, 'az', ['42195 m']);
  const zwei = ersetzeInZeile(eins, 'az', ['42,195 Kilometer', '42195 m']);
  assert.ok(zwei.includes('az:["42195 m","42,195 Kilometer"]'), 'ergänzt und entdoppelt');
});

test('ein Ablenker darf nicht die Antwort sein und keiner doppelt', () => {
  assert.throws(() => ersetzeInZeile(ZEILE, 'w', ['40 km', '42,195 km', '45 km']), /gleich der Antwort/);
  assert.throws(() => ersetzeInZeile(ZEILE, 'w', ['40 km', '40 km', '45 km']), /zwei Ablenker sind gleich/);
  assert.throws(() => ersetzeInZeile(ZEILE, 'w', ['40 km', '42 km']), /genau drei/);
});

test('die Kennung stimmt mit der aus data/index.js überein', () => {
  const beispiel = CARDS[0];
  assert.equal(kennung(beispiel.q, beispiel.cat), beispiel.id);
});

/* Ein getipptes Minus direkt hinter einer Klammer ging verloren: „(-b" wurde zu
   „b". Getroffen hat das die meistgetippte Formel der Schulmathematik – wer die
   Mitternachtsformel am Handy eingab, bekam 0,50 und galt als falsch. Das
   typografische Minus (U+2212) war nie betroffen, deshalb fiel es nie auf. */
test('ein Minuszeichen hinter einer Klammer bleibt ein Vorzeichen', () => {
  const mitternacht = { a: 'x = (−b ± √(b² − 4ac)) / (2a)' };
  assert.ok(bewerte(mitternacht, 'x = (-b ± sqrt(b^2 - 4ac)) / (2a)') >= 0.8, 'ASCII-Fassung der Mitternachtsformel');
  assert.ok(bewerte(mitternacht, '(-b +- sqrt(b^2 - 4ac))/(2a)') >= 0.8, 'ohne Formelkopf, mit „+-" statt ±');
  assert.equal(normalize('(-5)'), 'minus 5');
  // Bindestriche im Wort bleiben Trenner, auch direkt hinter einer Klammer.
  assert.equal(normalize('(Nord-Süd)'), 'nord sued');
});

/* Ein Bindestrich zwischen zwei Zahlen ist mehrdeutig: „1618-1648" ist eine
   Spanne, „b^2-4ac" ein Rechenzeichen. Statt zu raten liest der Vergleich die
   Eingabe in beiden Lesarten und nimmt die bessere – beides gilt gleichzeitig. */
test('ein Bindestrich zwischen Zahlen ist eine Spanne', () => {
  const krieg = { a: '1618 bis 1648' };
  for (const ein of ['1618-1648', '1618–1648', '1618 bis 1648']) {
    assert.ok(bewerte(krieg, ein) >= 0.8, `„${ein}" gilt nicht als „1618 bis 1648"`);
  }
  // Und die Antwort muss auf sich selbst passen, egal welcher Strich getippt wird.
  const bmi = { a: 'normal 18,5–24,9' };
  assert.ok(bewerte(bmi, 'normal 18,5-24,9') >= 0.8, 'Bindestrich statt Halbgeviertstrich');
  // Mit Luft drumherum bleibt es ein Rechenzeichen.
  assert.equal(normalize('7 - 3'), '7 minus 3');
});

/* Am Handy wird abgekuerzt. Gemessen an 612 Eingaben, die ohne Kenntnis des
   Bewerters aufgeschrieben wurden, war das die groesste Gruppe zu Unrecht
   abgewiesener Antworten. */
test('uebliche Abkuerzungen gelten als das ausgeschriebene Wort', () => {
  const paare = [
    [{ a: 'Der Vertrag von Verdun' }, 'Vertrag v. Verdun'],
    [{ a: 'Klerus, Adel und Bauern' }, 'klerus, adel u. bauern'],
    [{ a: 'Zwischen Mars und Jupiter' }, 'zw. Mars u. Jupiter'],
    [{ a: 'Wegen der Neigung der Erdachse' }, 'wg. neigung der erdachse'],
    [{ a: '13,8 Milliarden Jahre' }, '13,8 Mrd. Jahre'],
    [{ a: 'Etwa sechs Millionen Juden' }, 'ca. 6 Mio. Juden'],
  ];
  for (const [karte, ein] of paare) {
    assert.ok(bewerte(karte, ein) >= 0.8, `„${ein}" gilt nicht als „${karte.a}"`);
  }
  // Abgekuerzt wird nach Bequemlichkeit, nicht nach Duden: Solche Kuerzel loest
  // der Vergleich an der Loesung selbst auf.
  assert.ok(bewerte({ a: 'Der systematische Fehler folgt einer falschen Regel' },
    'syst. Fehler folgt einer falschen Regel') >= 0.8, 'freie Abkuerzung am Wortstamm');
  // Aber nur, wenn der volle Wortlaut in der Loesung wirklich vorkommt.
  assert.ok(bewerte({ a: 'Der Bundesrat' }, 'Bundest.') < 0.8, 'erfundene Aufloesung');
  /* Roemische Zahlen sehen aus wie Kuerzel und stehen mit Punkt. Als Kuerzel
     gelesen waere „VII." ein Anfang von „VIII" – und der falsche Heinrich
     bekaeme 1,00. */
  assert.ok(bewerte({ a: 'Heinrich VIII.' }, 'Heinrich VII.') < 0.8, 'der falsche Heinrich');
  /* Der Schlusspunkt eines Satzes ist keine Abkuerzung: „VO₂max." darf nicht
     als „VO₂ maximal" gelesen werden, „Vitamin D." nicht als „Vitamin der". */
  assert.ok(bewerte({ a: 'VO₂max' }, 'VO₂max.') >= 0.8, 'Punkt am Satzende');
  assert.ok(bewerte({ a: 'Vitamin D' }, 'Vitamin D.') >= 0.8, 'Punkt am Satzende');
});

/* Ein Klammerzusatz darf auf beiden Seiten stehen – aber er darf nicht beide
   Seiten gleichzeitig stutzen, sonst vergleichen sich zwei Ruempfe. */
test('ein Klammerzusatz in der Eingabe ist erlaubt, stutzt aber nicht die Loesung', () => {
  assert.ok(bewerte({ a: 'Das Scherbengericht' }, 'Scherbengericht (Ostrakismos)') >= 0.8);
  assert.ok(bewerte({ a: '3 · (2x + 3)' }, '3 · (2x + 9)') < 0.8, 'falsche Zahl in der Klammer');
});

/* Auf „Wer schrieb den Faust?" antwortet man „Goethe". Die Regel ist eng
   gefasst, weil die naheliegende weite Fassung gemessen unbrauchbar ist: „das
   letzte Wort einer grossgeschriebenen Antwort" traefe auf 659 Karten zu und
   wuerde 86 Ablenker des Bestands durchwinken. */
test('bei einer Personenfrage gilt der Nachname allein', () => {
  const gilt = (id, ein) => bewerte(BY_ID[id], ein);
  const finde = (antwort) => CARDS.find(c => c.a === antwort);

  assert.ok(gilt(finde('Johann Wolfgang von Goethe').id, 'Goethe') >= 0.8, 'Goethe');
  assert.ok(gilt(finde('Margaret Thatcher').id, 'Thatcher') >= 0.8, 'Thatcher – Rollenfrage mit Eigenschaftswort');

  // Zwei verschiedene Menschen mit demselben Nachnamen: dann zaehlt der Vorname.
  for (const voll of ['Alexander Fleming', 'Gerd Müller']) {
    const k = finde(voll);
    assert.ok(bewerte(k, voll.split(' ').pop()) < 0.8, `„${voll}" ist ohne Vornamen nicht eindeutig`);
  }
  // Eine Stadt ist kein Verein, auch wenn sie im Vereinsnamen steht.
  assert.ok(bewerte(finde('Bayern München'), 'München') < 0.8, 'München ist eine eigene Antwort');
});

/* Was schon in der Frage steht, wiederholt beim Antworten niemand. */
test('ein Wort aus der Frage darf in der Antwort fehlen', () => {
  const runden = { q: 'Wie viele Runden hat ein 5000-Meter-Lauf?', a: '12,5 Runden' };
  assert.ok(bewerte(runden, '12,5') >= 0.8, '„12,5" auf eine Frage nach Runden');
  const schlaf = { q: 'Wie viele Stunden Schlaf braucht ein Erwachsener?', a: 'Sieben bis neun Stunden' };
  assert.ok(bewerte(schlaf, 'Sieben bis neun') >= 0.8);
  // Fehlen darf es, ersetzt werden nicht: ein ueberzaehliges Wort wiegt weiter schwer.
  const schwerer = { q: 'Was ist schwerer, Blei oder Eisen?', a: 'Blei' };
  assert.ok(bewerte(schwerer, 'Eisen') < 0.8, 'das falsche der beiden genannten Dinge');
  /* Nur Hauptwoerter, keine Formelzeichen: In „log(a) + log(b)" stehen „a" und
     „b" auch in der Frage, und durften sie fehlen, galt „log(a + b)". */
  const log = { q: 'Wie zerlegt man log(a · b)?', a: 'log(a) + log(b)' };
  assert.ok(bewerte(log, 'log(a + b)') < 0.8, 'die falsche Zerlegung');
});

/* Einheiten tippt man abgekuerzt. */
test('Einheitenkuerzel gelten wie das ausgeschriebene Wort', () => {
  const paare = [
    [{ a: 'Etwa 340 Meter pro Sekunde' }, '340 m/s'],
    [{ a: '9 Kilokalorien' }, '9 kcal'],
    [{ a: '371.000 km²' }, '371000 km2'],
    [{ a: '371.000 km²' }, '371000 km^2'],
  ];
  for (const [karte, ein] of paare) {
    assert.ok(bewerte(karte, ein) >= 0.8, `„${ein}" gilt nicht als „${karte.a}"`);
  }
  // „m" und „s" allein bleiben Formelzeichen und werden nicht zu Einheiten.
  assert.equal(normalize('m'), 'm');
  assert.equal(normalize('s'), 's');
  /* Mit und ohne Leerzeichen muss dasselbe herauskommen. Zwischen Ziffer und
     Buchstabe steht keine Wortgrenze, deshalb traf „9kcal" die Einheitenregel
     nicht und blieb „9 kcal", waehrend „9 kcal" zu „9 kilokalorien" wurde – wer
     enger tippt, bekam eine andere Lesart. Gefunden beim Lesen, nicht beim
     Messen: In der Tippprobe kommt kein solcher Fall vor. */
  for (const [eng, weit] of [['9kcal', '9 kcal'], ['12kg', '12 kg'], ['340m/s', '340 m/s']]) {
    assert.equal(normalize(eng), normalize(weit), `„${eng}" liest sich anders als „${weit}"`);
  }
  // Und die Flaeche bleibt in allen drei Schreibweisen dieselbe.
  assert.equal(normalize('371.000 km²'), normalize('371000 km2'));
  assert.equal(normalize('371000 km^2'), normalize('371000 km2'));
  /* Getrennt wird nur, wo VOR der Ziffer kein Buchstabe steht. Sonst gehoert
     sie in eine Formel und nicht zu einem folgenden Wort: „H2O" wurde sonst zu
     „h2 o", waehrend „H₂O" mit tiefgestellter Ziffer „h2o" blieb. */
  assert.equal(normalize('H2O'), normalize('H₂O'));
  assert.equal(normalize('H2O'), 'h2o');
});

/* Die Eins ist im Deutschen auch der unbestimmte Artikel. */
test('eine getippte Eins darf ein Artikel sein – aber nicht in einer Formel', () => {
  const karte = { q: 'Welche Anlageregel steckt hinter der Streuung?', a: 'Nicht alles auf eine Karte setzen' };
  assert.ok(bewerte(karte, 'nicht alles auf 1 Karte setzen') >= 0.8);
  // Wo eine Zahl im Spiel ist, ist die Eins ein Zahlwert und bleibt es.
  assert.ok(bewerte({ a: 'Etwa 1,5 Liter' }, 'Etwa 5 Liter') < 0.8, 'die Vorkommastelle');
  // Und in einer Formel steht sie nicht vor einem Hauptwort.
  assert.ok(bewerte({ a: 'e^(iπ) + 1 = 0' }, 'e^π + i = 0') < 0.8, 'die Eulersche Identitaet');
  assert.ok(bewerte({ a: 'Eine Funktion der Form y = mx + b' }, 'Eine Funktion der Form y = 1/(mx + b)') < 0.8);
});

/* Ein Datum tippt man in Ziffern. */
test('ein Datum in Ziffern gilt wie ein ausgeschriebenes', () => {
  assert.ok(bewerte({ a: '9. November 1989' }, '9.11.1989') >= 0.8);
  assert.ok(bewerte({ a: '8. Mai 1945' }, '8.5.1945') >= 0.8);
  assert.ok(bewerte({ a: '9. November 1989' }, '9.12.1989') < 0.8, 'der falsche Monat');
  // Der Tausenderpunkt bleibt davon unberuehrt.
  assert.equal(normalize('3.600 Meter'), '3600 meter');
});

/* Zwischen Zahl und Wort faellt das Leerzeichen beim Tippen weg, und zwischen
   Zahl und Variable ist das Malzeichen nur Schreibweise. */
test('„8bit" ist „8 Bit" und „2*x" ist „2x"', () => {
  assert.ok(bewerte({ a: '8 Bit' }, '8bit') >= 0.8);
  assert.ok(bewerte({ a: '2x' }, '2*x') >= 0.8);
  // Zwischen zwei Zahlen bleibt das Malzeichen ein Rechenzeichen.
  assert.ok(bewerte({ a: '3 · 4' }, '3 4') < 0.8);
});

/* ---------------- Wie oft weist die App eine richtige Antwort ab? ----------------

   Der Bewerter wurde immer nur von der einen Seite geprueft: Kein Ablenker darf
   durchgehen. Die andere Seite blieb ungemessen – und sie trifft den Alltag
   haerter, denn beim freien Abrufen tippt man, und jede zu Unrecht abgelehnte
   Eingabe ist ein Moment, der demotiviert.

   data/tippprobe.json enthaelt 306 Karten aus allen neun Kategorien, zu jeder
   vier Fassungen, aufgeschrieben ohne Kenntnis des Bewerters. Gemessen werden
   die beiden, die dem Tippen entsprechen: die knappste richtige Antwort und
   die, die man am Handy eingibt.

   Die App zeigt drei Rueckmeldungen (siehe revealRecall in app.js): ab 0,80
   „passt", ab 0,60 „knapp daneben – vergleich genau", darunter „du hattest".
   Die Note vergibt in jedem Fall der Nutzer selbst; falsch abgewiesen zu werden
   kostet also kein Wissen, sondern Zutrauen. Rot ist trotzdem der teure Fall.

   Der Test haelt einen Boden fest, keine Zielmarke. Besser darf es jederzeit
   werden – schlechter nicht unbemerkt. */
test('der Bewerter weist selten eine richtige Eingabe ab', async () => {
  const { readFileSync } = await import('node:fs');
  const proben = JSON.parse(readFileSync(new URL('../data/tippprobe.json', import.meta.url), 'utf8'));
  assert.equal(proben.length, 306);

  let n = 0, gruen = 0, rot = 0;
  const verschwunden = [];
  for (const p of proben) {
    const karte = BY_ID[p.id];
    if (!karte) { verschwunden.push(p.q); continue; }
    for (const art of ['kurz', 'getippt']) {
      if (typeof p[art] !== 'string' || !p[art].trim()) continue;
      const punkte = bewerte(karte, p[art]);
      n++;
      if (punkte >= 0.8) gruen++; else if (punkte < 0.6) rot++;
    }
  }
  /* Kennungen sind Streuwerte der Frage: Wer eine Frage umformuliert, loest den
     Eintrag hier ab. Ein paar davon sind normal, ein Schwall heisst, dass die
     Probe nicht mehr zum Bestand passt und neu gezogen werden muss. */
  assert.ok(verschwunden.length <= 10,
    `${verschwunden.length} Karten der Tippprobe gibt es nicht mehr:\n  ${verschwunden.slice(0, 12).join('\n  ')}`);

  const anteil = (x) => (100 * x / n).toFixed(1);
  /* Boden angehoben, nachdem vier Schreibweisen dazugekommen sind: „+" und „="
     zwischen Woertern, die Abkuerzungen h/min/sek/J./Wkt./v./Pkt. und drei
     weitere einordnende Woerter. 81,2 -> 82,7 % gruen, 6,0 -> 4,6 % rot. */
  assert.ok(gruen / n >= 0.82, `nur ${anteil(gruen)} % der getippten Antworten gelten (gemessen waren 82,7 %)`);
  assert.ok(rot / n <= 0.05, `${anteil(rot)} % der getippten Antworten gelten als glatt falsch (gemessen waren 4,6 %)`);
});

/* Das gelbe Band – „knapp daneben" – enthielt vier Muster, bei denen die
   Eingabe in Wahrheit richtig war. Gemessen an der Tippprobe: 88 gelbe
   Eingaben vorher, 78 danach. */
test('abgekuerzte Vornamen, „Std." und ein einleitendes „weil"', () => {
  const finde = (antwort) => CARDS.find(c => c.a === antwort);

  /* Wo der Nachname allein zaehlt, zaehlt auch der abgekuerzte Vorname davor.
     Ohne das bekam „G. Galilei" 0,60 – weniger als das blosse „Galilei",
     obwohl die Eingabe mehr weiss. */
  for (const [voll, kurz] of [['Galileo Galilei', 'G. Galilei'], ['Nelson Mandela', 'N. Mandela'],
                              ['Leonhard Euler', 'L. Euler']]) {
    assert.ok(bewerte(finde(voll), kurz) >= 0.8, `„${kurz}" gilt nicht als „${voll}"`);
  }
  // Namenspartikel sind kein Vorname und bleiben stehen.
  assert.ok(bewerte(finde('Johann Wolfgang von Goethe'), 'J. W. von Goethe') >= 0.8);
  // Wo die Kurzform gesperrt ist, hilft auch die Abkuerzung nicht.
  assert.ok(bewerte(finde('Alexander Fleming'), 'A. Fleming') < 0.8, 'zwei Flemings im Bestand');

  // „Std." ist die Stunde, „viel" ein Steigerungswort wie „sehr".
  assert.ok(bewerte({ a: 'Sieben bis neun Stunden' }, '7-9 std') >= 0.8);
  assert.ok(bewerte({ a: 'Weil Licht viel schneller ist als Schall' }, 'Licht schneller als Schall') >= 0.8);
  // Ein einleitendes „weil" ordnet die Antwort nur ein, so wie „aus" bei „Aus Sojabohnen".
  assert.ok(bewerte({ a: 'Weil der Luftdruck sinkt' }, 'Der Luftdruck sinkt') >= 0.8);
  /* Umgestellt bleibt es dagegen bei „knapp daneben": „geneigt ist" und „ist
     geneigt" sind dieselben Woerter in anderer Reihenfolge, und genau davor
     schuetzt die Regel, die „Upcycling fuehrt zurueck" von „Recycling schafft
     Hoeherwertiges" trennt. Ein Preis, den sie hier zahlt. */
  assert.ok(bewerte({ a: 'Weil die Erdachse geneigt ist' }, 'Die Erdachse ist geneigt') >= 0.6);
  /* Was der Vergleich weiterhin nicht kann, und zwar grundsaetzlich: trennbare
     Verben. „abkuehlt" und „kuehlt ... ab" sind fuer ihn zwei verschiedene
     Woerter. Das steht hier, damit niemand es fuer einen Fehler haelt – es zu
     beheben hiesse, Vorsilben zu zerlegen, und das trifft „umfahren" so gut
     wie „umfahren". */
  assert.ok(bewerte({ a: 'Weil sich Luft beim Aufsteigen abkühlt' }, 'Luft kühlt beim Aufsteigen ab') < 0.6);
  // Der englische Artikel faellt wie der deutsche weg.
  assert.ok(bewerte({ a: 'Die Sopranos' }, 'The Sopranos') >= 0.8);
});

/* Gefunden beim Nachziehen der Liste einleitender Woerter, aber aelter als die
   Aenderung: Die Abkuerzung auf 0,95 prueft, WELCHE Woerter vorkommen, nicht in
   welcher Folge. Die Vertauschungssperre weiter oben greift nur, wenn nichts
   fehlt und nichts uebrig ist – steht ein weglassbares Wort dazwischen, ist
   „fehlend" nicht leer und die Sperre faellt aus. */
test('vertauschte Woerter bleiben vertauscht, auch wenn ein Fuellwort dazwischensteht', () => {
  const kontra = BY_ID[CARDS.find(c => c.a === 'nicht B ⇒ nicht A').id];
  // Die Umkehrung ist gerade der Fehler, den diese Karte abfragt.
  assert.ok(bewerte(kontra, 'nicht A ⇒ nicht B') < 0.8, 'Umkehrung statt Kontraposition');
  // Alle zugelassenen Fassungen gelten unveraendert.
  for (const gut of ['nicht B ⇒ nicht A', 'wenn nicht B, dann nicht A', 'aus nicht B folgt nicht A']) {
    assert.ok(bewerte(kontra, gut) >= 0.8, `„${gut}" muss gelten`);
  }
  // „wegen" und „wenn" leiten eine Antwort ein wie „aus" – sie duerfen fehlen.
  assert.ok(bewerte({ a: 'Wegen der Neigung der Erdachse' }, 'Neigung der Erdachse') >= 0.8);
});

/* Gefunden beim blinden Beantworten des ganzen Bestands: Auf „Ab welchem Alter
   darf man waehlen?" antwortet man „Ab 18". Die Einheit steckt in der Frage,
   aber als „Alter" und nicht als „Jahre" – die Regel fuer wiederholte
   Fragewoerter greift dort deshalb nicht. */
test('das Einheitswort hinter einer Zahl darf fehlen – aber nur fehlen', () => {
  assert.ok(bewerte({ q: 'Ab welchem Alter darf man wählen?', a: 'Ab 18 Jahren' }, 'Ab 18') >= 0.8);
  assert.ok(bewerte({ a: 'Zwei Stunden' }, 'Zwei') >= 0.8);
  // Ein zusaetzliches Wort wiegt unveraendert schwer.
  assert.ok(bewerte({ a: 'Ab 18 Jahren' }, 'Ab 18 Jahren Haft') < 0.8);
  // Ohne Zahl in der Loesung traegt das Wort wieder Bedeutung.
  assert.ok(bewerte({ a: 'Die Jahre des Wachstums' }, 'Das Wachstum') < 0.8);
  // Und die Zahl selbst muss weiterhin stimmen.
  assert.ok(bewerte({ a: 'Vier Jahre' }, 'Fünf') < 0.8);
  assert.ok(bewerte({ a: 'Vier Jahre' }, 'Fünf Jahre') < 0.8);
});

/* Drei Maengel am Kartenwerkzeug, alle beim Anwenden von 321 Korrekturen
   aufgefallen – und zwar erst, als es zu spaet war: Der erste Lauf hatte 75
   Aenderungen geschrieben und brach dann ab. */
test('das Kartenwerkzeug haelt auch dem Ernstfall stand', async () => {
  const MIT_P = '{q:"Neue Frage?",p:"Alte Frage?",a:"Antwort",s:"X",d:1,t:"K",w:["a","b","c"]},';

  /* Die Nebenschreibweise wird hinter dem a-Feld eingefuegt, wo immer das steht.
     Vorher verlangte das Muster, dass a unmittelbar auf q folgt – bei jeder
     Karte, die schon einen alten Wortlaut traegt, steht der dazwischen. Der
     Fehler kam als „Cannot read properties of null" heraus. */
  const neu = ersetzeInZeile(MIT_P, 'az', ['Zweitname']);
  assert.ok(neu.includes('a:"Antwort",az:["Zweitname"]'), 'az schliesst ans a-Feld an');
  assert.ok(neu.includes('p:"Alte Frage?"'), 'der alte Wortlaut bleibt stehen');

  /* Eine Schreibweise, die schon dasteht, ergibt dieselbe Zeile. aendereAlle
     nimmt das als Normalfall hin, statt den ganzen Stapel abzubrechen. */
  assert.equal(ersetzeInZeile(neu, 'az', ['Zweitname']), neu, 'schon vorhanden bleibt unveraendert');

  /* Der Aufruf-Zweig darf nur starten, wenn DIESE Datei aufgerufen wurde. Sonst
     laeuft er mit, sobald ein anderes Skript kennung() importiert und selbst ein
     Argument hat – dann landet dessen Argument hier als Auftragsdatei. */
  /* Frueher mit `node -e`. Dort ist process.argv[1] leer, der Waechter faellt
     schon an seiner ersten Bedingung – die Lage, gegen die er schuetzen soll,
     wurde also gar nicht hergestellt. Jetzt laeuft ein wirklich FREMDES Skript
     mit einer wirklich vorhandenen Auftragsdatei als Argument: genau der Fall,
     in dem der Aufruf-Zweig frueher mitlief und fremde Daten als Auftrag las. */
  const ordner = mkdtempSync(join(tmpdir(), 'fremd-'));
  const auftrag = join(ordner, 'fremde-daten.json');
  writeFileSync(auftrag, JSON.stringify([{ id: CARDS[0].id, feld: 't', wert: 'DARF NICHT GESCHRIEBEN WERDEN' }]));
  const fremd = join(ordner, 'fremd.mjs');
  const wurzel = new URL('..', import.meta.url).pathname;
  writeFileSync(fremd, `import { kennung } from ${JSON.stringify(join(wurzel, 'scripts/karte-aendern.mjs'))};\n`
    + 'console.log(typeof kennung);\n');
  const vorher = readFileSync(join(wurzel, 'data', CARDS[0].cat + '.js'), 'utf8');
  const ausgabe = execFileSync(process.execPath, [fremd, auftrag], { encoding: 'utf8', cwd: wurzel });
  assert.match(ausgabe, /function/, 'der Import bleibt ohne Nebenwirkung');
  assert.doesNotMatch(ausgabe, /Aenderungen/, 'der Aufruf-Zweig darf nicht mitgelaufen sein');
  assert.equal(readFileSync(join(wurzel, 'data', CARDS[0].cat + '.js'), 'utf8'), vorher,
    'der Import eines fremden Skripts hat Kartendaten geschrieben');
});

/* Der Vorladebestand des Service Workers darf NUR aus der App bestehen.
   Aufgefallen beim ersten Deploy auf Vercel: Dort legt npm eine
   package-lock.json an, und die stand prompt in der Liste. Der Service Worker
   haette sie beim Installieren mit abgerufen – und scheitert ein einziger
   Abruf in cache.addAll, schlaegt die ganze Installation fehl und die App hat
   GAR KEINEN Offlinebestand. Ausserdem ging die fremde Datei in die
   Fassungskennung ein: dieselbe Quelle, lokal aa1d814849, auf Vercel
   2af30b3edc. */
test('der Service Worker laedt nur Dateien der App vor', async () => {
  const sw = readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
  const liste = JSON.parse(sw.match(/const ASSETS = (\[[\s\S]*?\]);/)[1]);
  assert.ok(liste.length > 20, 'die Liste ist unerwartet kurz');

  const ERLAUBT = /^\.\/(assets\/|data\/|icons\/|index\.html$|manifest\.webmanifest$)/;
  const fremd = liste.filter(f => !ERLAUBT.test(f));
  assert.deepEqual(fremd, [], `fremde Dateien im Vorladebestand: ${fremd.join(', ')}`);

  /* Und nichts, was nur der Werkstatt gehoert: Pruefsaetze und der
     Kennungsnachweis werden von der App nirgends importiert. Stuenden sie
     drin, boete jede Erweiterung eines Pruefsatzes allen Nutzern ein Update
     an, das nichts aendert. */
  const werkstatt = liste.filter(f => /(quizprobe|tippprobe|kennungen)\d*\.json$/.test(f));
  assert.deepEqual(werkstatt, [], `Werkstatt-Dateien im Vorladebestand: ${werkstatt.join(', ')}`);

  // Jede gelistete Datei muss es auch geben, sonst scheitert cache.addAll.
  for (const f of liste) {
    assert.doesNotThrow(() => readFileSync(new URL('../' + f.slice(2), import.meta.url)),
      `${f} steht im Vorladebestand, existiert aber nicht`);
  }

  /* Die Gegenrichtung fehlte: Die Pruefung fragte nur, ob etwas FREMDES
     drinsteht, nie, ob etwas NOETIGES fehlt. Alle fuenf Icons, das Stylesheet,
     jede Kartendatei haetten verschwinden koennen – die Liste waere kuerzer und
     der Test gruen geblieben, und die App startet offline nicht mehr. Die
     Sollmenge kommt aus index.html selbst, dann faengt sie auch Umbenennungen. */
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const verwiesen = [...html.matchAll(/(?:href|src)="(\.\/[^"#]+)"/g)].map(m => m[1]);
  assert.ok(verwiesen.length >= 15, `nur ${verwiesen.length} Verweise in index.html gefunden`);
  const fehlend = verwiesen.filter(f => !liste.includes(f) && !/icon-512/.test(f));
  assert.deepEqual(fehlend, [],
    `index.html verweist darauf, der Vorladebestand kennt es nicht: ${fehlend.join(', ')}`);
  for (const pflicht of ['./index.html', './manifest.webmanifest', './assets/js/app.js', './assets/css/app.css']) {
    assert.ok(liste.includes(pflicht), `${pflicht} fehlt im Vorladebestand`);
  }
});

/* Die Zahlenpruefung gegen den README hing an `if (readme)`. Ein Commit hat den
   README versehentlich geleert – die Datei war noch da, ihr Inhalt war leer,
   und leer ist falsy. Damit uebersprang die Inhaltspruefung alle neun
   Behauptungen und meldete weiter „0 Fehler". Nach dem Wiederherstellen waren
   vier davon falsch; die Pruefung hatte also nicht nur geschwiegen, sie hatte
   waehrend des Schweigens etwas zu sagen gehabt. */
test('eine leere oder fehlende README meldet die Inhaltsprüfung als Fehler', async () => {
  const wurzel = new URL('..', import.meta.url).pathname;
  const lauf = (dateiInhalt) => {
    const ordner = mkdtempSync(join(tmpdir(), 'readme-'));
    if (dateiInhalt !== null) writeFileSync(join(ordner, 'README.md'), dateiInhalt);
    try {
      execFileSync(process.execPath, [join(wurzel, 'scripts/check-content.mjs')],
        { encoding: 'utf8', cwd: ordner });
      return { code: 0, aus: '' };
    } catch (e) {
      return { code: e.status, aus: (e.stdout || '') + (e.stderr || '') };
    }
  };

  const leer = lauf('');
  assert.notEqual(leer.code, 0, 'eine leere README muss die Prüfung scheitern lassen');
  assert.match(leer.aus, /README\.md ist leer/);

  const nurWeiss = lauf('\n   \n');
  assert.match(nurWeiss.aus, /README\.md ist leer/, 'auch reines Weiß zählt als leer');

  const fehlt = lauf(null);
  assert.notEqual(fehlt.code, 0, 'eine fehlende README muss die Prüfung scheitern lassen');
  assert.match(fehlt.aus, /README\.md fehlt/);
});

/* Derselbe Fehler wie beim README, nur eine Datei weiter: Der Kennungsnachweis
   stand unter einem Wachposten, und sein Verschwinden war kein Fehler, sondern
   ein Hinweis – warn() zaehlt nicht in den Schlusscode. Damit liess sich die
   einzige Pruefung, die eine verlorene Kennung meldet, durch Loeschen einer
   Datei stilllegen. Zweiter stiller Weg: eine leere Liste. Dann ist weg =
   [].filter(...) garantiert [], und weil alle Kennungen als „neu" gelten, kam
   nicht einmal ein Hinweis heraus. Verliert eine Karte ihre Kennung, ist der
   Lernstand dazu beim naechsten Start jedes Nutzers weg. */
test('ein fehlender oder leerer Kennungsnachweis meldet sich als Fehler', async () => {
  const { mkdirSync, copyFileSync, writeFileSync: schreib } = await import('node:fs');
  const wurzel = new URL('..', import.meta.url).pathname;
  const lauf = (inhalt) => {
    const ordner = mkdtempSync(join(tmpdir(), 'kennung-'));
    copyFileSync(join(wurzel, 'README.md'), join(ordner, 'README.md'));
    mkdirSync(join(ordner, 'data'));
    if (inhalt !== null) schreib(join(ordner, 'data/kennungen.json'), inhalt);
    try {
      execFileSync(process.execPath, [join(wurzel, 'scripts/check-content.mjs')],
        { encoding: 'utf8', cwd: ordner });
      return { code: 0, aus: '' };
    } catch (e) { return { code: e.status, aus: (e.stdout || '') + (e.stderr || '') }; }
  };

  const fehlt = lauf(null);
  assert.notEqual(fehlt.code, 0, 'ein fehlender Nachweis muss die Prüfung scheitern lassen');
  assert.match(fehlt.aus, /kennungen\.json fehlt/);

  const leer = lauf('[]');
  assert.notEqual(leer.code, 0);
  assert.match(leer.aus, /kennungen\.json ist leer/);

  const nullBytes = lauf('');
  assert.notEqual(nullBytes.code, 0, 'auch 0 Bytes darf nicht in einen Stacktrace laufen');
  assert.match(nullBytes.aus, /kennungen\.json ist leer/);

  /* Und der ausgeduennte Nachweis: Er existiert, ist nicht leer – und deckt den
     Bestand trotzdem nicht mehr. Die Pruefkraft schrumpft dann still mit. */
  const duenn = lauf(JSON.stringify(['spo-12atet3']));
  assert.notEqual(duenn.code, 0);
  assert.match(duenn.aus, /fuehrt nur 1 von \d+ Kennungen/);
});

/* Greift eines der neun README-Muster ins Leere, war das frueher nur ein
   Hinweis – und ein Hinweis laesst das Tor offen. Damit liess sich jede der
   neun Zahlenpruefungen durch blosses Umformulieren des Satzes daneben
   abschalten, ohne dass irgendetwas rot wurde. */
test('ein README-Muster, das ins Leere greift, ist ein Fehler', async () => {
  const { readFileSync: lies, writeFileSync: schreib } = await import('node:fs');
  const wurzel = new URL('..', import.meta.url).pathname;
  const ordner = mkdtempSync(join(tmpdir(), 'muster-'));
  const text = lies(join(wurzel, 'README.md'), 'utf8');
  const umformuliert = text.replace('**Wissen des Tages** – ', '**Wissen des Tages**: ');
  assert.notEqual(umformuliert, text, 'der Satz, an dem das Merkanker-Muster haengt, muss auffindbar sein');
  schreib(join(ordner, 'README.md'), umformuliert);

  let aus = '';
  try {
    execFileSync(process.execPath, [join(wurzel, 'scripts/check-content.mjs')],
      { encoding: 'utf8', cwd: ordner });
    assert.fail('die Prüfung hätte scheitern müssen');
  } catch (e) { aus = (e.stdout || '') + (e.stderr || ''); }
  assert.match(aus, /die Zahl zu „Merkanker" ist nicht mehr auffindbar/);
});

test('Zusammen- oder getrennt geschrieben, Herrscherzahlen: dieselbe Antwort', () => {
  /* Gefunden bei der Pruefung einer Stichprobe: „Sechs-Tage-Krieg", „LZ129",
     „Friedrich 2" und „Friedrich der Zweite" galten als falsch. */
  const gleich = [['Sechs-Tage-Krieg', 'Der Sechstagekrieg'], ['6-Tage-Krieg', 'Der Sechstagekrieg'],
    ['LZ129', 'LZ 129'], ['Nordrheinwestfalen', 'Nordrhein-Westfalen'],
    ['Friedrich 2', 'Friedrich II.'], ['Friedrich der Zweite', 'Friedrich II.'],
    ['Ludwig 14', 'Ludwig XIV.'], ['Heinrich der Vierte', 'Heinrich IV.'],
    ['30 m', '30 Meter'], ['7,32m', '7,32 Meter'], ['49 EUR', '49 Euro'], ['2 kg', '2 Kilogramm'],
    ['1963/1964', '1963/64'], ['Eroica-Symphonie', 'Eroica-Sinfonie'],
    ['Peter', 'Peter 1.'], ['Formel eins', 'Formel 1']];
  for (const [ein, loesung] of gleich) assert.ok(similarity(ein, loesung) >= 0.95, `„${ein}" gilt nicht als „${loesung}"`);
  /* Die Gegenproben: Leerzeichen zwischen Ziffern tragen Bedeutung, und eine
     andere Herrscherzahl bleibt ein anderer Herrscher. */
  const verschieden = [['15 Liter', '1,5 Liter'], ['Ludwig 16', 'Ludwig XIV.'], ['Ludwig XVI.', 'Ludwig XIV.'],
    ['Friedrich der Dritte', 'Friedrich II.'], ['30 cm', '30 Meter'], ['3/40', '3/4'],
    ['1964/65', '1963/64'], ['Katharina 1.', 'Katharina II.'],
    ['Partizip', 'Partizip 1'], ['Formel', 'Formel 1']];
  // „Katharina 1." galt als „Katharina II." – die Eins fiel als Artikel weg.
  // „Partizip" galt als „Partizip 1" – dieselbe Eins, diesmal am Ende eines Namens.
  for (const [ein, loesung] of verschieden) assert.ok(similarity(ein, loesung) < 0.8, `„${ein}" gilt als „${loesung}"`);
});

test('Keine Karte traegt einen Schluessel doppelt', () => {
  /* Eine Karte, die schon einen Vorgaenger hatte, bekam beim Umformulieren ein
     zweites „p:". In JavaScript gewinnt still der letzte Schluessel – der aeltere
     Vorgaenger fiel weg und mit ihm der Lernstand derer, die noch auf ihm lernten. */
  const doppelt = [];
  for (const kat of new Set(CARDS.map(c => c.cat))) {
    const zeilen = readFileSync(new URL(`../data/${kat}.js`, import.meta.url), 'utf8').split('\n');
    zeilen.forEach((z, i) => {
      if (!z.startsWith('{q:')) return;
      /* Nur ausserhalb von Zeichenketten zaehlt ein Treffer: Zeichenketten vorher leeren. */
      const ohneText = z.replace(/"(?:[^"\\]|\\.)*"/g, '""');
      const echt = [...ohneText.matchAll(/[{,](\w+):/g)].map(m => m[1]);
      const mehrfach = echt.filter((k, j) => echt.indexOf(k) !== j);
      if (mehrfach.length) doppelt.push(`${kat}.js:${i + 1} ${[...new Set(mehrfach)].join(', ')}`);
    });
  }
  assert.deepEqual(doppelt, []);
});
