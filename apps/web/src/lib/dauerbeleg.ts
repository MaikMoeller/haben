import {
  type Allocation,
  dauerbelegKonto,
  dauerbelegKontierung,
  type DauerbelegKontierung,
  dauerbelegText,
  flaechenTeile,
  formatDecimal,
  parseEuro,
  PRIVATENTNAHME,
  type Recurrence,
  RECURRING_PLACEHOLDERS,
  vorschauTermine,
} from "@haben/core";
import type { SteuerNachweis } from "../components/DauerbelegDokument.tsx";
import { parseIso } from "./date-input.ts";
import { aendereBetragszeile, betragszeileAus, type Betragszeile } from "./betragszeile.ts";
import type { DauerbelegValues } from "./dauerbeleg-werte.ts";
import { formatDate } from "./format.ts";
import { flaecheAlsAllocation, LEERE_FLAECHE, type FlaecheText } from "./flaeche.ts";
import { type PlaceholderGroup, placeholderGroups } from "./placeholders.ts";

export type { DauerbelegValues } from "./dauerbeleg-werte.ts";

/** Vorlage als JSON und Vertrag als Datei für die Server Function saveDauerbeleg; `beleg`: Vorlage aus diesem Beleg (#3298) */
export function dauerbelegFormData(id: string | null, values: DauerbelegValues, file: File | null, beleg: string | null = null): FormData {
  const data = new FormData();
  if (id) data.set("id", id);
  if (beleg) data.set("beleg", beleg);
  data.set("vorlage", JSON.stringify(values));
  if (file) data.set("datei", file);
  return data;
}

/**
 * Platzhalter in Vertragsnummer und Notiz (#2855) fürs Feld, mit ihrem Wert am nächsten Termin. Ohne gültiges Datum nur
 * die Namen: Haben setzt sie erst mit dem Termin jedes Belegs ein.
 */
export function dauerbelegPlatzhalter(termin: string): PlaceholderGroup[] {
  // Bezug ist allein der Termin: {zeitraum} ist immer dessen Monat, nie ein Quartal oder eine Woche wie in der Rechnung
  const katalog = { ...RECURRING_PLACEHOLDERS, zeitraum: { ...RECURRING_PLACEHOLDERS.zeitraum, description: "Monat des Termins, z. B. November 2026" } };
  if (!parseIso(termin)) return placeholderGroups(katalog);
  const werte = Object.fromEntries(Object.keys(katalog).map((name) => [name, dauerbelegText(`{${name}}`, termin)]));
  return placeholderGroups(katalog, werte);
}

/** Eine Betragszeile einer Vorlage, wie das Formular sie speichert (#1975) */
export type VorlagenBetrag = DauerbelegValues["amounts"][number];

/**
 * Beträge einer Vorlage beim Speichern (#1975). Jede Zeile ist eine Position mit ihrer eigenen Kategorie (#355); eine
 * Kategorie der ganzen Vorlage, der Zeilen folgten, gibt es nicht mehr. Schlüssel und Verweis einer Zeile gehen mit; passt
 * ein Verweis nicht mehr (Zeile entfernt, anderer Satz, selbst keine Entnahme mehr), fällt er weg, denn maßgeblich ist der
 * Betrag der Entnahme, nicht der Verweis. Eine Zeile ohne Kategorie lässt das Formular nicht speichern (`dauerbelegErrors`);
 * käme sie doch an, wiese der Server sie ab.
 */
export function vorlagenBetraege(
  betraege: readonly { taxRate: VorlagenBetrag["taxRate"]; net: number; tax: number }[],
  zeilen: readonly (DauerbelegKontierung & {
    category?: string | null;
    description?: string;
    zeilenKey?: string;
    parentKey?: string | null;
    allocation?: Allocation | null;
  })[],
): {
  taxRate: VorlagenBetrag["taxRate"];
  net: number;
  tax: number;
  category: string;
  description: string;
  key?: string;
  parentKey?: string;
  allocation?: Allocation;
  ownAccountId?: string;
  kost1Id?: string;
  kost2Id?: string;
}[] {
  const gespeichert = betraege.map((betrag, i) => {
    const { category, description, zeilenKey, allocation } = zeilen[i]!;
    return {
      ...betrag,
      category: category ?? "",
      description: description ?? "",
      ...dauerbelegKontierung(zeilen[i]!),
      ...(zeilenKey ? { key: zeilenKey } : {}),
      ...(allocation ? { allocation } : {}),
    };
  });
  return gespeichert.map((zeile, i) => {
    const parentKey = zeilen[i]?.parentKey;
    const ausgang = parentKey ? gespeichert.find((z) => z.key === parentKey) : undefined;
    const passt = ausgang && zeile.category === PRIVATENTNAHME && ausgang.category !== PRIVATENTNAHME && ausgang.taxRate === zeile.taxRate;
    if (passt) return { ...zeile, parentKey: parentKey! };
    if (!parentKey) return zeile;
    // Ohne passenden Verweis bleibt keine Fläche: Sie gehört an eine Entnahme mit Verweis (#2812), sonst wiese der Server
    // den gespeicherten Stand als „Fläche nur an einem Privatanteil“ ab.
    const { allocation: _flaeche, ...ohneFlaeche } = zeile;
    return ohneFlaeche;
  });
}

/**
 * Eine Änderung an einer Zeile des Formulars (#2812): Wie `aendereBetragszeile`, und eine Entnahme nach Fläche folgt dem Satz
 * ihrer Position. Sie hat keinen eigenen Satz zur Auswahl; bliebe ihrer beim Satzwechsel stehen, fiele beim Speichern ihr
 * Verweis weg (`vorlagenBetraege`), und die Vorlage ließe sich nicht mehr speichern.
 */
export function aendereVorlagenZeile(zeilen: readonly Betragszeile[], key: number, patch: Partial<Omit<Betragszeile, "key">>): Betragszeile[] {
  const geaendert = zeilen.map((a) => (a.key === key ? aendereBetragszeile(a, patch, false) : a));
  const rate = patch.taxRate;
  if (rate === undefined) return geaendert;
  const position = geaendert.find((a) => a.key === key);
  return geaendert.map((a) => (position?.zeilenKey !== undefined && a.parentKey === position.zeilenKey && a.flaeche ? { ...a, taxRate: rate } : a));
}

/** Was an einer Zeile zählt, wenn ein Satz je Kategorie oder eigenem Konto einmal steht */
interface Satzzeile {
  taxRate: number;
  category?: string | null;
  ownAccountId?: string | null;
  parentKey?: string | null;
}

/** Eine Entnahme mit Verweis auf ihre Position (#1975, #2812): Ihr Satz ist der der Position, eine je Position */
const mitVerweis = (z: { category?: string | null; parentKey?: string | null }) => z.category === PRIVATENTNAHME && Boolean(z.parentKey);

/** Eine Entnahme mit Fläche hängt an ihrer Position und zählt nicht als eigene sichtbare Position (#2812). */
export const dauerbelegUnterzeile = (a: Betragszeile) => a.flaeche !== undefined && a.parentKey != null;

/**
 * Ob es den Satz einer Zeile schon darüber gibt (#1975): je Kategorie oder eigenem Konto einmal, wie der Server prüft
 * (dauerbelegProbleme).
 * Neben einer Zeile darf eine Entnahme mit demselben Satz stehen. Eine Zeile ohne Kategorie stößt sich an nichts.
 */
export function satzSchonDarueber(zeilen: readonly Satzzeile[], i: number): boolean {
  const zeile = zeilen[i]!;
  // Eine Entnahme mit Verweis zählt bei ihrer Position wie in dauerbelegProbleme (#355): Sie steht ausgeblendet darunter, ein
  // Fehler an ihr sperrte das Speichern, ohne dass man ihn sieht
  if (mitVerweis(zeile)) return false;
  const konto = dauerbelegKonto(zeile);
  return konto !== null && satzVergeben(zeilen.slice(0, i), zeile.taxRate, konto);
}

/**
 * Ob ein Satz in dieser Kategorie oder auf diesem eigenen Konto (`dauerbelegKonto`, #3673) schon in einer anderen Zeile
 * steht (#1975, #2816): je Konto einmal, wie der Server prüft. Zwei Positionen in verschiedenen Kategorien dürfen denselben Satz tragen (Telefon 30,00 € und Internet 10,00 €
 * beide zu 19 %), deshalb bietet jede Zeile die Sätze ihrer eigenen Kategorie an, nicht die des ganzen Formulars.
 */
export function satzVergeben(
  zeilen: readonly Satzzeile[],
  rate: number,
  konto: string,
  /** Platz der Zeile, die den Satz bekommen soll: Sie selbst zählt nicht */
  ausser = -1,
): boolean {
  return zeilen.some((z, j) => j !== ausser && !mitVerweis(z) && dauerbelegKonto(z) === konto && z.taxRate === rate);
}

/** Eine gespeicherte Zeile ohne Betrag, deren Satz eine andere Zeile mit Betrag trägt: Sie steht mit 0,00 da, nicht leer */
export function nullNebenBetrag(zeilen: readonly { taxRate: number; net: number; tax: number }[], i: number): boolean {
  const zeile = zeilen[i]!;
  return zeile.net === 0 && zeile.tax === 0 && zeilen.some((z, j) => j !== i && z.taxRate === zeile.taxRate && (z.net !== 0 || z.tax !== 0));
}

/**
 * Die Beträge der Zeilen mit Fläche (#2812): Die Fläche steht an der Entnahme, ihre Ausgangsposition trägt den ganzen
 * Betrag. Aus dem Satz der Fläche entsteht die Entnahme (flaechenTeile, B2), die Ausgangsposition behält den betrieblichen
 * Rest; zusammen ergeben beide centgenau die eingegebene Zeile. Die Entnahme bekommt ihre `allocation` fürs Speichern.
 * Ohne Fläche bleiben die Beträge, wie sie eingegeben sind.
 */
export function flaechenBetraege(
  betraege: readonly { taxRate: VorlagenBetrag["taxRate"]; net: number; tax: number }[],
  zeilen: readonly { category?: string | null; zeilenKey?: string; parentKey?: string | null; flaeche?: FlaecheText }[],
): { betraege: { taxRate: VorlagenBetrag["taxRate"]; net: number; tax: number }[]; allocation: (Allocation | null)[] } {
  const geteilt = betraege.map((b) => ({ ...b }));
  const allocation = zeilen.map((z) => (z.flaeche ? flaecheAlsAllocation(z.flaeche) : null));
  // Je Steuersatz und Flächensatz eine Rundungsgruppe (#3035): Der Anteil wird einmal aus der Summe gerundet und
  // nach dem größten Rest verteilt. Sonst hinge der Cent der Entnahme davon ab, in wie viele Positionen die Vorlage
  // geschnitten ist; zwei verschiedene Flächen teilten sich sonst einen Cent.
  const gruppen = new Map<number, { anteil: number; ausgang: number }[]>();
  zeilen.forEach((zeile, i) => {
    if (!allocation[i]) return;
    const ausgang = zeile.parentKey ? zeilen.findIndex((z) => z.zeilenKey === zeile.parentKey) : -1;
    if (ausgang < 0) return;
    const satz = geteilt[ausgang]!.taxRate;
    gruppen.set(satz, [...(gruppen.get(satz) ?? []), { anteil: i, ausgang }]);
  });
  for (const gruppe of gruppen.values()) {
    const teile = flaechenTeile(
      gruppe.map((g) => ({ betrag: { net: geteilt[g.ausgang]!.net, tax: geteilt[g.ausgang]!.tax }, allocation: allocation[g.anteil]! })),
    );
    gruppe.forEach((g, k) => {
      geteilt[g.ausgang] = { ...geteilt[g.ausgang]!, net: teile[k]!.business.net, tax: teile[k]!.business.tax };
      geteilt[g.anteil] = { ...geteilt[g.anteil]!, net: teile[k]!.private.net, tax: teile[k]!.private.tax };
    });
  }
  return { betraege: geteilt, allocation };
}

/**
 * Eine gespeicherte Vorlage fürs Formular (#2812): Die Entnahme, deren Betrag aus einer Fläche entsteht, kommt mit ihrer
 * Ausgangsposition als **eine** Zeile ins Formular, denn die Fläche teilt den ganzen Betrag, und den trägt die Position.
 * Gespeichert steht der ganze Betrag auf zwei Zeilen verteilt (betrieblicher Rest und Entnahme); ohne das Zusammenführen
 * teilte `flaechenBetraege` beim Speichern nur den Rest ein zweites Mal, und die Vorlage schrumpfte bei jedem Öffnen.
 * Die Entnahme bleibt als Zeile mit der Fläche stehen (`allocation`), Beträge und Satz folgen ihrer Position.
 */
export function zeilenAusVorlage(amounts: readonly VorlagenBetrag[]): VorlagenBetrag[] {
  const zeilen = amounts.map((a) => ({ ...a }));
  zeilen.forEach((zeile, i) => {
    if (zeile.allocation?.kind !== "area" || !zeile.parentKey) return;
    const ausgang = zeilen.findIndex((z) => z.key !== undefined && z.key === zeile.parentKey);
    if (ausgang < 0) return;
    const position = zeilen[ausgang]!;
    zeilen[ausgang] = { ...position, net: position.net + zeile.net, tax: position.tax + zeile.tax };
    zeilen[i] = { ...zeile, taxRate: position.taxRate, net: 0, tax: 0 };
  });
  return zeilen;
}

/**
 * Was das Formular beim Speichern schickt (#2812): erst die Flächen teilen (flaechenBetraege), dann die Zeilen schreiben
 * (vorlagenBetraege). Beides zusammen ist die Runde, die eine geöffnete Vorlage unverändert überstehen muss.
 */
export function formularBetraege(
  betraege: readonly { taxRate: VorlagenBetrag["taxRate"]; net: number; tax: number }[],
  zeilen: readonly (DauerbelegKontierung & {
    category?: string | null;
    description?: string;
    zeilenKey?: string;
    parentKey?: string | null;
    flaeche?: FlaecheText;
  })[],
): VorlagenBetrag[] {
  const { betraege: geteilt, allocation } = flaechenBetraege(betraege, zeilen);
  return vorlagenBetraege(
    geteilt,
    zeilen.map((zeile, i) => ({ ...zeile, allocation: allocation[i] ?? null })),
  );
}

/**
 * Eine Entnahme nach Fläche unter einer Position (#2812): Gibt es unter der Position schon eine Entnahme, etwa den
 * Privatanteil nach Prozent aus #1975, wird **sie** zur Zeile nach Fläche, statt dass eine zweite Entnahme dazukommt — sonst
 * stünde der Privatanteil doppelt in der Vorlage und damit auf jedem Beleg. Ihre Beträge gehören danach zur Position, denn
 * die Fläche teilt den ganzen Betrag. Ohne Entnahme darunter kommt eine leere Zeile dazu; ihre Beträge entstehen beim
 * Speichern aus der Fläche.
 */
export function anteilMitFlaeche(zeilen: readonly Betragszeile[], positionKey: number, neuerKey: number): Betragszeile[] {
  const i = zeilen.findIndex((x) => x.key === positionKey);
  const position = zeilen[i];
  if (!position?.zeilenKey) return [...zeilen];
  const vorhanden = zeilen.findIndex((x) => x.category === PRIVATENTNAHME && x.parentKey === position.zeilenKey);
  // Steht darunter schon eine Fläche, bleibt alles, wie es ist
  if (vorhanden >= 0 && zeilen[vorhanden]!.flaeche) return [...zeilen];
  const anteil: Betragszeile = {
    ...betragszeileAus(vorhanden >= 0 ? zeilen[vorhanden]!.key : neuerKey, position.taxRate, 0, 0, true, false),
    category: PRIVATENTNAHME,
    parentKey: position.zeilenKey,
    flaeche: LEERE_FLAECHE,
  };
  if (vorhanden < 0) return [...zeilen.slice(0, i + 1), anteil, ...zeilen.slice(i + 1)];
  // Die Beträge der bisherigen Entnahme trägt jetzt die Position; die Fläche teilt sie beim Speichern neu
  const net = (parseEuro(position.net) ?? 0) + (parseEuro(zeilen[vorhanden]!.net) ?? 0);
  const tax = (parseEuro(position.tax) ?? 0) + (parseEuro(zeilen[vorhanden]!.tax) ?? 0);
  const ganz = { ...position, net: formatDecimal(net), tax: formatDecimal(tax), gross: formatDecimal(net + tax) };
  return zeilen.map((zeile, j) => (j === i ? ganz : j === vorhanden ? anteil : zeile));
}

/**
 * Der Ankertag aus dem Feld (#3390): eine ganze Zahl von 1 bis 31. Fehlt er oder ist er ungültig, zählt der Tag des
 * Termins, wie beim Speichern ohne Feld.
 */
export function ankertagAus(anchorDay: number | string, nextDate: string): number {
  const tag = typeof anchorDay === "number" ? anchorDay : Number(anchorDay);
  return Number.isInteger(tag) && tag >= 1 && tag <= 31 ? tag : Number(nextDate.slice(8, 10));
}

/**
 * Die nächsten Termine, wie sie nach dem Speichern gälten (Seitenspalte „Nächster Beleg“): mit dem Ankertag aus dem
 * Feld (#3390). Aus dem Monatsletzten wird so nach dem 28.02. wieder der 31.03.
 */
export function naechsteTermine(v: { nextDate: string; recurrence: Recurrence | ""; endDate: string; anchorDay: number | string }, anzahl: number): string[] {
  if (!v.recurrence || !parseIso(v.nextDate) || (v.endDate && !parseIso(v.endDate))) return [];
  const anchorDay = ankertagAus(v.anchorDay, v.nextDate);
  return vorschauTermine({ nextDate: v.nextDate, recurrence: v.recurrence, anchorDay, endDate: v.endDate || null }, anzahl);
}

/**
 * Beim Ändern des Termins folgt der Ankertag dessen Tag, solange das Feld nicht von Hand geändert wurde (#3390): Wer den
 * Termin verschiebt, meint den Ankertag mit; ein von Hand gesetzter oder bei geleertem Termin bleibt, wie er ist.
 */
export function ankerMitTermin(anchorDay: string, neuerTermin: string, vonHand: boolean): string {
  return vonHand || !parseIso(neuerTermin) ? anchorDay : neuerTermin.slice(8, 10);
}

/** Kategorien der Positionen, ohne den Privatanteil (#355): Die Vorlage selbst hat keine Kategorie mehr */
export function kategorienDerVorlage(amounts: readonly { category: string }[], label: ReadonlyMap<string, string>): string {
  const kategorien = [...new Set(amounts.map((a) => a.category).filter((k) => k !== PRIVATENTNAHME))];
  return kategorien.map((k) => label.get(k) ?? k).join(", ");
}

/**
 * Kategorie und Satz einer neuen Position (#2274, #355): die Kategorie der letzten Position, samt ihrem eigenen Konto wie am
 * Beleg (#3673), mit deren erstem freien Satz.
 * Eine Entnahme gibt ihre Kategorie nicht weiter, die Auswahl bietet sie nicht an und die neue Position wäre unbemerkt
 * privat; eine Entnahme nach Fläche hängt ohnehin an ihrer Position. Ist jeder Satz vergeben, kommt die Position ohne
 * Kategorie, gewählt wird sie dann an der Position.
 */
export function neuePosition<Satz extends number>(
  zeilen: readonly Satzzeile[],
  saetze: readonly Satz[],
): { taxRate: Satz; category: string | null; ownAccountId?: string } {
  const letzte = zeilen.findLast((z) => z.category && z.category !== PRIVATENTNAHME);
  const konto = letzte ? dauerbelegKonto(letzte) : null;
  const frei = konto === null ? undefined : saetze.find((r) => !satzVergeben(zeilen, r, konto));
  if (!letzte || frei === undefined) return { taxRate: saetze[0]!, category: null };
  return { taxRate: frei, category: letzte.category ?? null, ...(letzte.ownAccountId == null ? {} : { ownAccountId: letzte.ownAccountId }) };
}

/**
 * „Nicht ausgewiesen“ (#355): Ohne Steuerausweis steht jede Position mit 0 %, so wie der Beleg sie bucht. Der eingegebene
 * Betrag bleibt, die Steuer fällt weg; der Satz steht dann nur zum Lesen da.
 */
export function ohneSteuerausweis(zeilen: readonly Betragszeile[]): Betragszeile[] {
  return zeilen.map((z) => (z.taxRate === 0 ? z : aendereBetragszeile({ ...z, basis: "net" }, { taxRate: 0 }, false)));
}

/**
 * Beim Laden einer Vorlage ohne Steuerausweis: auf 0 % nur, wenn danach kein Satz in einer Kategorie doppelt steht. Eine
 * ältere Vorlage mit zwei Sätzen in derselben Kategorie (etwa Miete zu 19 % und 7 %, beide ohne Steuer) behält ihre Sätze,
 * sonst ließe sie sich nicht mehr speichern, auch wenn nur die Bezeichnung geändert wird.
 */
export function ohneSteuerausweisBeimLaden(zeilen: readonly Betragszeile[]): Betragszeile[] {
  const ohne = ohneSteuerausweis(zeilen);
  return ohne.some((_, i) => satzSchonDarueber(ohne, i)) ? [...zeilen] : ohne;
}

/**
 * Zurück aus „Nicht ausgewiesen“ (#1100, #355): Jede Position, die dort niemand angefasst hat, bekommt Satz, Steuer und
 * Brutto von vor dem Wechsel zurück. Ein Fehlklick ändert so weder den Satz noch ein eingegebenes Brutto um einen Cent.
 * Was unter „keine“ geändert wurde, bleibt, wie `steuerausweisUmschalten` es gesetzt hat.
 */
export function steuerausweisZurueck(
  zeilen: readonly Betragszeile[],
  gemerkt: { von?: SteuerNachweis; vorher: readonly Betragszeile[]; ohne: readonly Betragszeile[] },
): Betragszeile[] {
  const zurueck = zeilen.map((z) => {
    const ohne = gemerkt.ohne.find((o) => o.key === z.key);
    const vorher = gemerkt.vorher.find((v) => v.key === z.key);
    // Das Netto bleibt beim Umschalten stehen: Ist es noch das von „keine“, hat dort niemand die Position geändert
    if (!ohne || !vorher || ohne.net !== z.net || dauerbelegKonto(ohne) !== dauerbelegKonto(z)) {
      // Neu oder geändert: Bei der Kleinbetragsrechnung ist der sichtbare Betrag der Endbetrag (§ 35 Abs. 1 UStDV)
      return gemerkt.von === "kleinbetrag" ? aendereBetragszeile(z, { gross: z.net }, false) : z;
    }
    const { taxRate, net, tax, gross, basis, taxTouched } = vorher;
    return { ...z, taxRate, net, tax, gross, basis, taxTouched };
  });
  // Eine Entnahme nach Fläche, die erst unter „keine“ dazukam, hat kein „vorher“ und folgt ihrer Position
  return entnahmenFolgenPosition(zurueck);
}

/**
 * Eine Entnahme nach Fläche trägt den Satz ihrer Position (#2812). Bliebe ein anderer stehen, etwa nach dem Umschalten des
 * Steuerausweises, fiele beim Speichern ihr Verweis weg (`vorlagenBetraege`) und mit ihm die Fläche (#355).
 */
export function entnahmenFolgenPosition(zeilen: readonly Betragszeile[]): Betragszeile[] {
  return zeilen.map((z) => {
    const position = z.flaeche && z.parentKey ? zeilen.find((p) => p.zeilenKey === z.parentKey) : undefined;
    return position && position.taxRate !== z.taxRate ? { ...z, taxRate: position.taxRate } : z;
  });
}

/**
 * Vertragszeitraum einer Vorlage für Liste und Detail (#3274): beide Grenzen „gilt ab … bis …“, nur Beginn „gilt ab …“,
 * nur Ende „bis …“, ohne beide leer. Der Vertragsbeginn steuert den Lauf nicht, er steht nur an der Vorlage.
 */
export function zeitraumText(startDate: string | null | undefined, endDate: string | null | undefined): string {
  if (startDate && endDate) return `gilt ab ${formatDate(startDate)} bis ${formatDate(endDate)}`;
  if (startDate) return `gilt ab ${formatDate(startDate)}`;
  if (endDate) return `bis ${formatDate(endDate)}`;
  return "";
}

/**
 * Beim Anlegen folgt der Vertragsbeginn dem ersten Termin, solange er ihm noch gleich ist (#3274): Wer den Termin
 * verschiebt, meint den Vertragsbeginn mit; ein geändertes oder geleertes Feld bleibt, wie es ist.
 */
export function startMitTermin(startDate: string, alterTermin: string, neuerTermin: string): string {
  return startDate !== "" && startDate === alterTermin ? neuerTermin : startDate;
}
