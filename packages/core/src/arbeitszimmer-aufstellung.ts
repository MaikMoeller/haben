import { type Cents, formatHundredths } from "./money.ts";

/*
 * Jahresaufstellung des häuslichen Arbeitszimmers (#2934, docs/pauschalen.md): ein Blatt für den Steuerberater, das zeigt,
 * wie sich die Aufwendungen zusammensetzen. Es rechnet nichts nach — die Beträge kommen je Buchungszeile aus dem Journal,
 * die Fläche aus `document_splits.allocation` der Entnahme (docs/adr/positionen-allocation.md). Pauschale und tatsächliche
 * Kosten stehen „anstelle“ voneinander (§ 4 Abs. 5 Satz 1 Nr. 6b Satz 3 EStG), das Wahlrecht gilt fürs Jahr (BMF v.
 * 15.8.2023, BStBl I S. 1551, Rn. 1). Deshalb zwei getrennte Blöcke und keine Gesamtsumme über beide Wege: Diese Rückgabe
 * hat kein Feld, das sie addiert, und die Vorlage setzt nur, was hier steht.
 *
 * Die Abschnitte kommen aus den Belegen, nicht aus der Pauschale (#3000): Haben sperrt die Übermittlung, solange Pauschale
 * und Belege im selben Jahr gebucht sind (`arbeitszimmerIssues`); die Abschnitte hängen trotzdem nur an den Belegen, die
 * Monate der Pauschale erzeugen keinen. Je Fläche ein Abschnitt von der ersten bis zur letzten Buchung dieser Fläche — etwa
 * vor und nach einem Umzug. Welche Monate das Zimmer Mittelpunkt der gesamten betrieblichen Tätigkeit war, steht bei
 * tatsächlichen Kosten nirgends; das Blatt sagt es in einem Satz.
 */

/**
 * Fläche einer Kostenzeile: Arbeitszimmer und ganze Wohnung in Quadratmetern (gespeichert in Tausendsteln, hier in qm),
 * `prozent` ist der betriebliche Anteil in Hundertsteln Prozent (1837 = 18,37 %, aufgerundet wie `flaechenSatz`).
 */
export interface AufstellungFlaeche {
  arbeitszimmer: number;
  wohnung: number;
  prozent: number;
}

/** Eine Zeile des Blattes: ein Betrag, wie er gebucht ist, mit dem Beleg und der Fläche, aus der er entstand */
export interface AufstellungKostenzeile {
  bezeichnung: string;
  beleg: string | null;
  /** Buchungsdatum im Journal (YYYY-MM-DD); danach richtet sich der Monat im Abschnitt */
  datum: string;
  netto: Cents;
  /** Umsatzsteuer der Position; nicht der nach § 15 Abs. 4 UStG abziehbare Teil. Bei einer Abrechnung über einen Zeitraum der betriebliche Teil der Saldo-USt (#3369) */
  steuer: Cents;
  /** Anteil, der in der Anlage EÜR steht (E6003101); negativ bei einem Storno */
  betrieblich: Cents;
  /** Anteil, der als Entnahme gebucht ist; ohne Fläche und ohne Entnahme 0 */
  privat: Cents;
  konto: string;
  /** Kennzahl der Anlage EÜR, heute immer E6003101 */
  zeile: string;
  flaeche: AufstellungFlaeche | null;
}

/** Ein Zeitraum in Monaten: erster und letzter Monat der Buchungen einer Fläche, aus den Belegen statt aus der Pauschale */
export interface AufstellungZeitraum {
  von: number;
  bis: number;
}

/** Die gebuchte Jahrespauschale des Jahres nach Storno; `null`, wenn keine gebucht ist */
export interface AufstellungPauschale {
  betrag: Cents;
  monate: number[];
}

export interface AufstellungEingabe {
  jahr: number;
  /** Die gebuchten Zeilen des Jahres; die Abschnitte entstehen aus ihrer Fläche, nicht aus den Monaten der Pauschale */
  kosten: readonly AufstellungKostenzeile[];
  pauschale: AufstellungPauschale | null;
}

/** Ein Block: die Kosten einer Fläche mit ihren Summen. Die Pauschale ist kein solcher Block. */
export interface AufstellungBlock {
  titel: string;
  zeilen: AufstellungKostenzeile[];
  summeBetrieblich: Cents;
  summePrivat: Cents;
}

export interface ArbeitszimmerAufstellung {
  kopf: { jahr: number; titel: string };
  zeitraeume: AufstellungBlock[];
  pauschale: (AufstellungPauschale & { satz: string }) | null;
  hinweise: string[];
}

const MONATE = ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November", "Dezember"];

/** Satz aus § 4 Abs. 5 Satz 1 Nr. 6b Sätze 3 und 4 EStG; er nennt den Betrag, nicht den gebuchten */
const PAUSCHALE_SATZ =
  "Die Jahrespauschale beträgt 1.260 € im Jahr und ermäßigt sich um 105 € für jeden vollen Kalendermonat, in dem das Arbeitszimmer nicht der Mittelpunkt der gesamten betrieblichen Tätigkeit war (§ 4 Abs. 5 Satz 1 Nr. 6b Sätze 3 und 4 EStG).";

/** Zeitraum in Worten: „Januar bis Juni“, bei einem Monat nur „Mai“ */
export function zeitraumText({ von, bis }: AufstellungZeitraum): string {
  return von === bis ? MONATE[von - 1]! : `${MONATE[von - 1]} bis ${MONATE[bis - 1]}`;
}

/** Fläche in Worten: „16,00 von 48,00 qm“; die Zeile trägt Meter, keine Tausendstel */
const flaecheText = (flaeche: AufstellungFlaeche): string =>
  `${formatHundredths(Math.round(flaeche.arbeitszimmer * 100))} von ${formatHundredths(Math.round(flaeche.wohnung * 100))} qm`;

/**
 * Schlüssel einer Fläche: Buchungen mit derselben Fläche gehören in einen Abschnitt, ohne Fläche ist der Schlüssel leer.
 * `prozent` steht bewusst nicht darin (#3000, N3): Es folgt aus den beiden Flächen (`flaechenSatz`), unterscheidet also
 * keine zwei Flächen, teilte aber eine Fläche in zwei Abschnitte mit gleichem Titel, sobald der gespeicherte Satz abweicht.
 */
const flaecheSchluessel = (flaeche: AufstellungFlaeche | null): string => (flaeche === null ? "" : `${flaeche.arbeitszimmer}|${flaeche.wohnung}`);

/** Jahr eines Buchungsdatums (YYYY-MM-DD); eine Zeile aus einem anderen Jahr gehört nicht in die Abschnitte dieses Jahres */
const jahrVon = (datum: string): number => Number(datum.slice(0, 4));

/** Monat eines Buchungsdatums, 1 bis 12; ein unlesbares Datum zählt als 0 (kein Zeitraum) */
const monatVon = (datum: string): number => {
  const monat = Number(datum.slice(5, 7));
  return Number.isInteger(monat) && monat >= 1 && monat <= 12 ? monat : 0;
};

const block = (titel: string, zeilen: readonly AufstellungKostenzeile[]): AufstellungBlock => ({
  titel,
  // Stabil nach Datum: gleiche Tage behalten die Reihenfolge, in der sie gebucht sind
  zeilen: [...zeilen].sort((a, b) => a.datum.localeCompare(b.datum)),
  summeBetrieblich: zeilen.reduce((summe, z) => summe + z.betrieblich, 0),
  summePrivat: zeilen.reduce((summe, z) => summe + z.privat, 0),
});

/** Erster und letzter Monat der Zeilen einer Fläche; ein Datum ohne lesbaren Monat zählt nicht mit */
function zeitraumVon(zeilen: readonly AufstellungKostenzeile[]): AufstellungZeitraum {
  const monate = zeilen.map((z) => monatVon(z.datum)).filter((m) => m >= 1);
  return monate.length === 0 ? { von: 1, bis: 12 } : { von: Math.min(...monate), bis: Math.max(...monate) };
}

/**
 * Die Abschnitte des Blattes aus den Belegen selbst: je Fläche ein Abschnitt von der ersten bis zur letzten Buchung, etwa
 * vor und nach einem Umzug. Ohne Fläche gibt es keinen Zeitraum; diese Zeilen stehen zusammen im Abschnitt „Jahr“.
 * Sortiert nach dem ersten Monat, der Abschnitt ohne Fläche zuletzt.
 */
function abschnitte(imJahr: readonly AufstellungKostenzeile[]): AufstellungBlock[] {
  const jeFlaeche = new Map<string, { flaeche: AufstellungFlaeche | null; zeilen: AufstellungKostenzeile[] }>();
  for (const zeile of imJahr) {
    const gruppe = jeFlaeche.get(flaecheSchluessel(zeile.flaeche)) ?? { flaeche: zeile.flaeche, zeilen: [] };
    gruppe.zeilen.push(zeile);
    jeFlaeche.set(flaecheSchluessel(zeile.flaeche), gruppe);
  }
  return [...jeFlaeche.values()]
    .map((gruppe) => ({ ...gruppe, zeitraum: zeitraumVon(gruppe.zeilen) }))
    .sort((a, b) => {
      // Die Zeilen ohne Fläche tragen keinen Zeitraum und stehen deshalb hinter den Flächen
      if (a.flaeche === null || b.flaeche === null) return a.flaeche === null ? (b.flaeche === null ? 0 : 1) : -1;
      return a.zeitraum.von - b.zeitraum.von || a.zeitraum.bis - b.zeitraum.bis;
    })
    .map((gruppe) => block(gruppe.flaeche === null ? "Jahr" : `${zeitraumText(gruppe.zeitraum)} · ${flaecheText(gruppe.flaeche)}`, gruppe.zeilen));
}

/** Die Kosten eines Jahres als Aufstellung: zwei getrennte Wege, je Fläche ein Block, nie eine Gesamtsumme */
export function arbeitszimmerAufstellung({ jahr, kosten, pauschale }: AufstellungEingabe): ArbeitszimmerAufstellung {
  const hinweise: string[] = [
    // Der Satz, der die beiden Wege trennt: Er steht vor den Blöcken, nicht als Summe darunter
    `Jahrespauschale und tatsächliche Kosten stehen anstelle voneinander (§ 4 Abs. 5 Satz 1 Nr. 6b Satz 3 EStG), das Wahlrecht gilt für das Jahr (BMF v. 15.8.2023, Rn. 1). In die Zeile E6003101 gehört nur eines von beidem; dieses Blatt zeigt beide getrennt und addiert sie nicht.`,
    "Ein Anteil, der als Miete für Geschäftsräume gebucht ist, steht in der Zeile E6003201 und deshalb nicht auf diesem Blatt: Hier stehen nur Aufwendungen der Kategorie Häusliches Arbeitszimmer.",
    // Der Satz, der die fehlende Handeingabe ersetzt (#3000): Die Monate mit Mittelpunkt stehen bei tatsächlichen Kosten nirgends
    "Welche Monate das Zimmer Mittelpunkt der gesamten betrieblichen Tätigkeit war, führt dieses Blatt bei tatsächlichen Kosten nicht: Die Abschnitte kommen aus den Belegen selbst, je Fläche einer von der ersten bis zur letzten Buchung (§ 4 Abs. 7 EStG führt die Aufzeichnungen der Betrieb).",
  ];

  // Die Jahrespauschale gibt es erst ab 2023; ohne den Satz sucht man in einem älteren Jahr vergeblich nach ihr
  if (jahr < 2023 && pauschale === null)
    hinweise.push(`Die Jahrespauschale gibt es erst ab 2023. Für ${jahr} zeigt das Blatt deshalb nur die tatsächlichen Aufwendungen.`);

  // Eine Zeile, deren Buchungsdatum nicht im Jahr des Blattes liegt, gehört nicht in dessen Abschnitte: Sie stünde sonst als
  // Januar-Aufwand des Vorjahres auf dem Blatt (#3000). Sie verschwindet aber auch nicht, sondern bekommt einen eigenen
  // Block — sonst merkt niemand, dass der Beleg im falschen Jahr liegt.
  const imJahr = kosten.filter((z) => jahrVon(z.datum) === jahr);
  const ausserhalb = kosten.filter((z) => jahrVon(z.datum) !== jahr);

  // Ohne Zeile im Jahr bleibt ein leerer Abschnitt „Jahr“ stehen: Das Blatt wirkt sonst, als hätte es nichts zu sagen
  const bloecke = abschnitte(imJahr);
  if (bloecke.length === 0) bloecke.push(block("Jahr", []));

  if (ausserhalb.length > 0) {
    bloecke.push(block(`Außerhalb des Jahres ${jahr}`, ausserhalb));
    const jahre = [...new Set(ausserhalb.map((z) => jahrVon(z.datum)))].sort((a, b) => a - b);
    hinweise.push(
      `Aufwendungen mit Buchungsdatum in ${jahre.join(", ")} stehen in einem eigenen Block: Sie liegen außerhalb des Jahres ${jahr} und gehören nicht in dessen Abschnitte. ` +
        "In die Zeile E6003101 gehören nur Aufwendungen des Jahres; Buchungsdatum und Jahr prüfen.",
    );
  }

  // Eine Pauschale über 0,00 € ist keine: Sie stünde als Zeile über null Euro mit dem vollen Gesetzestext auf dem Blatt und
  // sähe wie eine Aufwendung aus (#3000). Gebucht ist dann nichts, der Block entfällt, und der Hinweis sagt es.
  const gebuchtePauschale = pauschale && pauschale.betrag > 0 ? pauschale : null;
  if (pauschale !== null && gebuchtePauschale === null)
    hinweise.push(
      `Für ${jahr} ist keine Jahrespauschale über 0,00 € gebucht: Ohne Betrag steht sie nicht auf diesem Blatt, und in die Zeile E6003101 gehören die tatsächlichen Kosten.`,
    );

  if (imJahr.length === 0)
    hinweise.push(
      "Für das Arbeitszimmer sind in diesem Jahr keine Aufwendungen gebucht. Steht der Anteil noch in der Zeile der Miete, gehört er nicht hierher.",
    );

  return {
    kopf: { jahr, titel: `Jahresaufstellung häusliches Arbeitszimmer ${jahr}` },
    zeitraeume: bloecke,
    pauschale: gebuchtePauschale ? { ...gebuchtePauschale, satz: PAUSCHALE_SATZ } : null,
    hinweise,
  };
}
