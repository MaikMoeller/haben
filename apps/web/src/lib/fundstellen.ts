import { type BasisPoints, csvDecimal, formatDecimal, formatTaxRate } from "@haben/core";
import type { PageText } from "@speicherstadt/pdf/text-layer";
import { formatDate } from "./format.ts";

/*
 * Fundstellen der Werte eines Belegs in seinem PDF (#2028): Wo steht die Rechnungsnummer, das Datum, der Betrag, den das
 * Formular zeigt? Gesucht wird in den Wörtern der Textebene (dieselben, die man in der Vorschau markiert, #2155), nicht
 * mit der KI: Ein Wert hat eine Fundstelle, wenn er dort so oder in einer üblichen Schreibweise steht. Ein Scan oder Foto
 * hat keine Textebene und deshalb keine Fundstellen. Hier ohne Server und DOM, für Server und Browser.
 */

/** Lage auf der Seite als Anteil von Breite und Höhe (0 bis 1), von oben links: So folgt sie Zoom und Drehung des Blatts */
export interface Box {
  x: number;
  y: number;
  breite: number;
  hoehe: number;
}

/** Ein gesuchter Wert: Feld des Formulars, sein Name, der Wert zum Anzeigen und die Schreibweisen, in denen er stehen kann */
export interface Gesucht {
  /** Wie im Formular: `invoiceNumber`, `position-2`, `steuer-1900`, `gesamt` … */
  feld: string;
  name: string;
  wert: string;
  schreibweisen: string[];
  /** Kommt der Wert mehrfach vor, gilt der letzte: Summen stehen unter den Zeilen. Sonst der erste, der Kopf steht oben */
  letzter?: boolean;
  /**
   * Weitere Schreibweisen in derselben Zeile der Seite, etwa der Betrag rechts neben der Beschreibung einer Position:
   * Die Box reicht dann über beide. Zellen einer Tabelle sind eigene Zeilen der Textebene; es zählt die Höhe.
   */
  dazu?: string[];
  /** Fehlt der Wert im Text, ist das ein Hinweis: Er steht so nicht auf dem Beleg */
  hinweisOhne: boolean;
}

export interface Fundstelle {
  /** Ab 1, in der Reihenfolge des Formulars; dieselbe Nummer steht im Beleg und am Feld */
  nr: number;
  feld: string;
  name: string;
  wert: string;
  /** Ab 1 */
  seite: number;
  box: Box;
}

export interface Fundstellen {
  gefunden: Fundstelle[];
  /** Werte, die im Text des Belegs nicht vorkommen; leer, wenn der Beleg keinen Text hat */
  nichtGefunden: { feld: string; name: string; wert: string }[];
  /** Textblöcke je Seite (1-basiert) als Seitenanteile, damit Box-Nummern weder sich noch Text überdecken */
  text?: Record<number, Box[]>;
}

/** Kürzer findet sich fast alles irgendwo: eine 12 als Menge, ein Datum als Teil einer Nummer */
const MINDESTLAENGE = 3;

/** Für den Vergleich: klein, ohne Leerraum und unsichtbare Zeichen. Wörter einer Zeile werden so ohne Abstand verbunden */
const kompakt = (text: string): string =>
  text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s\u00ad\u200b-\u200d\ufeff]/g, "");

const istZeichen = (zeichen: string | undefined): boolean => zeichen !== undefined && /[\p{L}\p{N}]/u.test(zeichen);

/** Text wie Rechnungsnummer, Name oder Beschreibung: so, wie er im Feld steht */
const textSchreibweisen = (text: string): string[] => (kompakt(text).length >= MINDESTLAENGE ? [text] : []);

const MONATE_DE = ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November", "Dezember"];
const MONATE_EN = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** Ein Datum (`2025-09-30`) in den Schreibweisen deutscher und englischer Rechnungen */
function datumSchreibweisen(iso: string): string[] {
  const [jahr, monat, tag] = iso.split("-");
  if (!jahr || !monat || !tag) return [];
  const t = String(Number(tag));
  const m = String(Number(monat));
  const kurz = jahr.slice(2);
  const de = MONATE_DE[Number(monat) - 1]!;
  const en = MONATE_EN[Number(monat) - 1]!;
  return [
    `${tag}.${monat}.${jahr}`,
    `${t}.${m}.${jahr}`,
    `${tag}.${monat}.${kurz}`,
    iso,
    `${tag}/${monat}/${jahr}`,
    `${monat}/${tag}/${jahr}`,
    `${tag}-${monat}-${jahr}`,
    `${t}. ${de} ${jahr}`,
    `${t} ${en} ${jahr}`,
    `${en} ${t}, ${jahr}`,
    `${t} ${en.slice(0, 3)} ${jahr}`,
    `${en.slice(0, 3)} ${t}, ${jahr}`,
  ];
}

/** Ein Betrag in Cent, ohne Vorzeichen (ein Minus davor stört nicht): mit und ohne Tausenderpunkt, deutsch und englisch */
function betragSchreibweisen(cent: number): string[] {
  const deutsch = [formatDecimal(Math.abs(cent)), csvDecimal(Math.abs(cent))];
  const englisch = deutsch.map((text) => text.replace(/[.,]/g, (z) => (z === "." ? "," : ".")));
  return [...new Set([...deutsch, ...englisch])];
}

interface Treffer {
  seite: number;
  zeile: number;
  /** Wörter der Zeile von bis (einschließlich) */
  von: number;
  bis: number;
}

/** Eine Zeile, einmal für alle Suchen aufbereitet: ihr Text ohne Leerraum, zu jedem Zeichen sein Wort, wo Wörter beginnen */
interface Zeile {
  text: string;
  wortAn: number[];
  anfang: Set<number>;
}

function zeileAus(woerter: readonly { text: string }[]): Zeile {
  const zeile: Zeile = { text: "", wortAn: [], anfang: new Set() };
  woerter.forEach((wort, i) => {
    zeile.anfang.add(zeile.text.length);
    const teil = kompakt(wort.text);
    zeile.text += teil;
    for (let k = 0; k < teil.length; k++) zeile.wortAn.push(i);
  });
  zeile.anfang.add(zeile.text.length);
  return zeile;
}

const istZiffer = (zeichen: string | undefined): boolean => zeichen !== undefined && /\p{N}/u.test(zeichen);

/** Geht die Zahl über die Grenze hinaus: Ziffer oder Trennzeichen mit Ziffer dahinter („1.190,00“ um „190,00“) */
const zahlGehtWeiter = (zeichen: string | undefined, danach: string | undefined, randDerSuche: string | undefined) =>
  istZiffer(randDerSuche) && (istZiffer(zeichen) || (zeichen !== undefined && /[.,']/.test(zeichen) && istZiffer(danach)));

/**
 * Alle Stellen einer Schreibweise in einer Zeile. Ein Treffer beginnt und endet an einer Wortgrenze oder neben einem
 * Zeichen, das weder Buchstabe noch Ziffer ist: „1,28“ steht nicht in „11,28“, wohl aber in „€1,28“ und in „1 1,28“
 * (Menge 1, Betrag 1,28). Ein Betrag steht auch nicht im Rest einer größeren Zahl: „190,00“ nicht in „1.190,00“.
 */
function inZeile({ text, wortAn, anfang }: Zeile, suche: string): { von: number; bis: number }[] {
  const treffer: { von: number; bis: number }[] = [];
  for (let start = text.indexOf(suche); start !== -1; start = text.indexOf(suche, start + 1)) {
    const ende = start + suche.length;
    const vorne = anfang.has(start) || ((!istZeichen(text[start - 1]) || !istZeichen(suche[0])) && !zahlGehtWeiter(text[start - 1], text[start - 2], suche[0]));
    const hinten = anfang.has(ende) || ((!istZeichen(text[ende]) || !istZeichen(suche.at(-1))) && !zahlGehtWeiter(text[ende], text[ende + 1], suche.at(-1)));
    if (vorne && hinten) treffer.push({ von: wortAn[start]!, bis: wortAn[ende - 1]! });
  }
  return treffer;
}

/** Die Box um Wörter einer Zeile, in Punkt */
function boxUm(seite: PageText, zeile: number, von: number, bis: number): Box {
  const woerter = seite.lines[zeile]!.words.slice(von, bis + 1);
  const x = Math.min(...woerter.map((w) => w.x));
  const y = Math.min(...woerter.map((w) => w.y));
  return { x, y, breite: Math.max(...woerter.map((w) => w.x + w.width)) - x, hoehe: Math.max(...woerter.map((w) => w.y + w.height)) - y };
}

const vereint = (a: Box, b: Box): Box => {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x, y, breite: Math.max(a.x + a.breite, b.x + b.breite) - x, hoehe: Math.max(a.y + a.hoehe, b.y + b.hoehe) - y };
};

/** Liegt b auf der Höhe von a: Ihre Mitten liegen weniger als die halbe Höhe der niedrigeren auseinander */
const gleicheHoehe = (a: Box, b: Box): boolean => Math.abs(a.y + a.hoehe / 2 - (b.y + b.hoehe / 2)) < Math.min(a.hoehe, b.hoehe) / 2;

const suchtexte = (schreibweisen: readonly string[]): string[] => [...new Set(schreibweisen.map(kompakt).filter((s) => s.length >= MINDESTLAENGE))];

/**
 * Sucht die Werte in den Seiten (die erste ist Seite 1; null für eine Seite, die sich nicht lesen ließ) und nummeriert
 * die gefundenen in der Reihenfolge von `gesucht`. Ein Wort gehört höchstens einem Wert: Steht dieselbe Beschreibung in
 * drei Positionen, bekommt jede ihre eigene Zeile, und ein Betrag, der schon ein anderer Wert ist, zählt nicht doppelt.
 */
export function fundstellenSuchen(gesucht: readonly Gesucht[], seiten: readonly (PageText | null)[]): Fundstellen {
  const mitText = seiten.some((seite) => seite?.lines.some((zeile) => zeile.words.length > 0));
  if (!mitText) return { gefunden: [], nichtGefunden: [] };
  const belegt = new Set<string>();
  const frei = (t: Treffer) => {
    for (let w = t.von; w <= t.bis; w++) if (belegt.has(`${t.seite}:${t.zeile}:${w}`)) return false;
    return true;
  };
  const belegen = (t: Treffer) => {
    for (let w = t.von; w <= t.bis; w++) belegt.add(`${t.seite}:${t.zeile}:${w}`);
  };
  // Jede Zeile einmal: Je Wert und Schreibweise neu aufbereitet, hielte ein langer Beleg den Server Sekunden auf
  const zeilen = seiten.map((seite) => seite?.lines.map((zeile) => zeileAus(zeile.words)) ?? []);
  /**
   * Treffer in Lesereihenfolge (Seite, Zeile, Stelle in der Zeile), auf Wunsch nur in einer Seite; ohne `auchBelegt`
   * nur auf freien Wörtern
   */
  const finden = (suchen: string[], nurSeite?: number, auchBelegt = false): Treffer[] =>
    seiten
      .flatMap((seite, s) =>
        !seite || (nurSeite !== undefined && s !== nurSeite)
          ? []
          : seite.lines.flatMap((_, z) => {
              const inDieser = suchen.flatMap((suche) => inZeile(zeilen[s]![z]!, suche)).sort((a, b) => a.von - b.von);
              return inDieser.map((t) => ({ seite: s, zeile: z, ...t }));
            }),
      )
      .filter(auchBelegt ? () => true : frei);
  const ergebnis: Fundstellen = { gefunden: [], nichtGefunden: [] };
  for (const wert of gesucht) {
    const suchen = suchtexte(wert.schreibweisen);
    if (suchen.length === 0) continue;
    // Steht der Wert auf Wörtern, die ein anderer Wert schon belegt hat (dieselbe Zahl als Position und als Gesamt,
    // #3056), ist er nicht „so nicht im Beleg gefunden“: Er zeigt auf dieselbe Stelle, ohne sie erneut zu belegen.
    const alle = finden(suchen, undefined, true);
    const offen = alle.filter(frei);
    const treffer = (wert.letzter ? offen.at(-1) : offen[0]) ?? (wert.letzter ? alle.at(-1) : alle[0]);
    if (!treffer) {
      if (wert.hinweisOhne) ergebnis.nichtGefunden.push({ feld: wert.feld, name: wert.name, wert: wert.wert });
      continue;
    }
    belegen(treffer);
    const seite = seiten[treffer.seite]!;
    let box = boxUm(seite, treffer.zeile, treffer.von, treffer.bis);
    const dazu = wert.dazu ? finden(suchtexte(wert.dazu), treffer.seite).find((t) => gleicheHoehe(box, boxUm(seite, t.zeile, t.von, t.bis))) : undefined;
    if (dazu) {
      belegen(dazu);
      box = vereint(box, boxUm(seite, dazu.zeile, dazu.von, dazu.bis));
    }
    ergebnis.gefunden.push({
      nr: ergebnis.gefunden.length + 1,
      feld: wert.feld,
      name: wert.name,
      wert: wert.wert,
      seite: treffer.seite + 1,
      box: { x: box.x / seite.width, y: box.y / seite.height, breite: box.breite / seite.width, hoehe: box.hoehe / seite.height },
    });
  }
  if (ergebnis.gefunden.length > 0) {
    const text: Record<number, Box[]> = {};
    for (const f of ergebnis.gefunden) {
      if (!text[f.seite]) text[f.seite] = textBloecke(seiten[f.seite - 1]!);
    }
    ergebnis.text = text;
  }
  return ergebnis;
}

const runden = (n: number) => Math.round(n * 10_000) / 10_000;

/** Fasst eng stehende Wörter einer Zeile zu Textblöcken (0 bis 1) zusammen; Spaltenlücken bleiben für Box-Nummern frei */
function textBloecke(seite: PageText): Box[] {
  const bloecke: Box[] = [];
  for (const zeile of seite.lines) {
    let akt: { x0: number; y0: number; x1: number; y1: number; h: number } | null = null;
    for (const w of [...zeile.words].sort((a, b) => a.x - b.x)) {
      if (akt && w.x - akt.x1 <= Math.max(akt.h, w.height) * 1.2) {
        akt.x1 = Math.max(akt.x1, w.x + w.width);
        akt.y0 = Math.min(akt.y0, w.y);
        akt.y1 = Math.max(akt.y1, w.y + w.height);
        akt.h = Math.max(akt.h, w.height);
      } else {
        if (akt)
          bloecke.push({
            x: runden(akt.x0 / seite.width),
            y: runden(akt.y0 / seite.height),
            breite: runden((akt.x1 - akt.x0) / seite.width),
            hoehe: runden((akt.y1 - akt.y0) / seite.height),
          });
        akt = { x0: w.x, y0: w.y, x1: w.x + w.width, y1: w.y + w.height, h: w.height };
      }
    }
    if (akt)
      bloecke.push({
        x: runden(akt.x0 / seite.width),
        y: runden(akt.y0 / seite.height),
        breite: runden((akt.x1 - akt.x0) / seite.width),
        hoehe: runden((akt.y1 - akt.y0) / seite.height),
      });
  }
  return bloecke;
}

/** Was vom Beleg gesucht wird, wie gespeichert; Beträge in Belegwährung */
export interface BelegWerte {
  /** Aus E-Rechnung oder KI ausgelesen: Dann sind Nummer, Datum und USt-IdNr., die nicht im Text stehen, einen Hinweis wert */
  ausgelesen: boolean;
  /**
   * Steuer je Satz und Gesamt, wie die Auslesung sie gelesen hat (`lautBelegGelesen`): Nur ein gespeicherter Wert, der so
   * gelesen wurde, ist einen Hinweis wert. Gerechnete (§ 13b, Kleinbetragsrechnung, Summe der Positionen) stehen oft nicht da
   */
  gelesen?: { gesamt: number | null; steuer: Record<number, number> } | null;
  supplierName: string;
  supplierUstId: string;
  invoiceNumber: string;
  documentDate: string | null;
  serviceFrom: string | null;
  serviceTo: string | null;
  dueDate: string | null;
  /**
   * In der Reihenfolge des Belegs; ein Privatanteil nennt in `parentId` den Platz (ab 1) seiner Position.
   * `betrag` brutto, `netto` ohne Steuer: Eine Zeile des Belegs druckt das eine oder das andere
   */
  positionen: { description: string; betrag: number; netto?: number; parentId?: number | null }[];
  /** Steuer je Satz in Belegwährung */
  saetze: { taxRate: BasisPoints; tax: number | null }[];
  gesamt: number | null;
}

const betragAnzeige = (cent: number) => formatDecimal(Math.abs(cent));

/**
 * Die gesuchten Werte in der Reihenfolge des Formulars. Eine Position wird an ihrer Beschreibung gesucht und mit ihrem
 * Betrag daneben (brutto oder netto) umrahmt, ohne Beschreibung am Betrag; ihr Betrag zählt mit einem abgespaltenen Privatanteil, so steht er
 * auf dem Beleg. Nicht gefunden ist ein Hinweis bei Nummer, Daten, USt-IdNr., Steuer und Gesamt; der Name des Lieferanten
 * steht oft anders auf dem Beleg als in den Kontakten, und eine Position teilt man auch selbst auf.
 */
export function gesuchteWerte(beleg: BelegWerte): Gesucht[] {
  const hinweis = beleg.ausgelesen;
  const werte: Gesucht[] = [];
  const text = (feld: string, name: string, wert: string, hinweisOhne: boolean) => {
    if (wert.trim()) werte.push({ feld, name, wert: wert.trim(), schreibweisen: textSchreibweisen(wert.trim()), hinweisOhne });
  };
  const datum = (feld: string, name: string, iso: string | null, hinweisOhne: boolean) => {
    if (iso) werte.push({ feld, name, wert: formatDate(iso), schreibweisen: datumSchreibweisen(iso), hinweisOhne });
  };
  text("supplierName", "Lieferant", beleg.supplierName, false);
  text("invoiceNumber", "Rechnungsnummer", beleg.invoiceNumber, hinweis);
  datum("documentDate", "Belegdatum", beleg.documentDate, hinweis);
  datum("serviceFrom", "Leistung von", beleg.serviceFrom, false);
  datum("serviceTo", "Leistung bis", beleg.serviceTo, false);
  datum("dueDate", "Fällig am", beleg.dueDate, false);
  text("supplierUstId", "USt-IdNr. des Lieferanten", beleg.supplierUstId, hinweis);
  let nr = 0;
  beleg.positionen.forEach((p, i) => {
    if (p.parentId) return;
    nr++;
    const anteile = beleg.positionen.filter((x) => x.parentId === i + 1);
    const betrag = anteile.reduce((summe, x) => summe + x.betrag, p.betrag);
    const netto = p.netto === undefined ? undefined : anteile.reduce((summe, x) => summe + (x.netto ?? 0), p.netto);
    const betraege = [betrag, netto].flatMap((b) => (b ? betragSchreibweisen(b) : []));
    const beschreibung = p.description.trim();
    const name = `Position ${nr}`;
    if (textSchreibweisen(beschreibung).length > 0) {
      werte.push({ feld: `position-${nr}`, name, wert: beschreibung, schreibweisen: [beschreibung], dazu: betraege, hinweisOhne: false });
    } else if (betrag !== 0) {
      werte.push({ feld: `position-${nr}`, name, wert: betragAnzeige(betrag), schreibweisen: betraege, hinweisOhne: false });
    }
  });
  for (const satz of beleg.saetze) {
    if (!satz.tax) continue;
    werte.push({
      feld: `steuer-${satz.taxRate}`,
      name: `USt ${formatTaxRate(satz.taxRate)}`,
      wert: betragAnzeige(satz.tax),
      schreibweisen: betragSchreibweisen(satz.tax),
      letzter: true,
      hinweisOhne: hinweis && beleg.gelesen?.steuer[satz.taxRate] === satz.tax,
    });
  }
  if (beleg.gesamt) {
    werte.push({
      feld: "gesamt",
      name: "Gesamt",
      wert: betragAnzeige(beleg.gesamt),
      schreibweisen: betragSchreibweisen(beleg.gesamt),
      letzter: true,
      hinweisOhne: hinweis && beleg.gelesen?.gesamt === beleg.gesamt,
    });
  }
  return werte;
}
